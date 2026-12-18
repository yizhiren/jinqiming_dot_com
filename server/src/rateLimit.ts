import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  dailyIpMax?: number;
  dailyGlobalMax?: number;
  onLimited?: () => void;
}

interface DailyCounter {
  dayKey: string;
  globalCount: number;
  ipCounts: Map<string, number>;
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  return req.socket.remoteAddress || 'unknown';
}

export function pruneBuckets(buckets: Map<string, Bucket>, cutoff: number): void {
  for (const [key, bucket] of buckets.entries()) {
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    if (bucket.timestamps.length === 0) {
      buckets.delete(key);
    }
  }
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function ensureCurrentDay(daily: DailyCounter, nowMs: number): void {
  const today = utcDayKey(nowMs);
  if (daily.dayKey !== today) {
    daily.dayKey = today;
    daily.globalCount = 0;
    daily.ipCounts.clear();
  }
}

function checkDailyQuota(
  daily: DailyCounter,
  ip: string,
  options: RateLimitOptions
): string | null {
  if (options.dailyGlobalMax && daily.globalCount >= options.dailyGlobalMax) {
    return '今日全站对话额度已用完，明天再来聊吧。';
  }
  const ipCount = daily.ipCounts.get(ip) || 0;
  if (options.dailyIpMax && ipCount >= options.dailyIpMax) {
    return '你今天的对话次数已达上限，明天再来聊吧。';
  }
  return null;
}

function recordDailyHit(daily: DailyCounter, ip: string): void {
  daily.globalCount += 1;
  daily.ipCounts.set(ip, (daily.ipCounts.get(ip) || 0) + 1);
}

export function createRateLimiter(
  options: RateLimitOptions,
  nowFn: () => number = Date.now
) {
  const buckets = new Map<string, Bucket>();
  const daily: DailyCounter = {
    dayKey: utcDayKey(nowFn()),
    globalCount: 0,
    ipCounts: new Map<string, number>(),
  };

  const cleanupTimer = setInterval(() => {
    pruneBuckets(buckets, nowFn() - options.windowMs);
  }, Math.max(options.windowMs, 60000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = extractClientIp(req);
    const now = nowFn();
    ensureCurrentDay(daily, now);

    const quotaError = checkDailyQuota(daily, ip, options);
    if (quotaError) {
      options.onLimited?.();
      res.status(429).json({ error: quotaError });
      return;
    }

    const cutoff = now - options.windowMs;
    const bucket = buckets.get(ip) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= options.maxRequests) {
      options.onLimited?.();
      res.status(429).json({ error: '请求太快啦，稍微歇几秒再聊。' });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(ip, bucket);
    recordDailyHit(daily, ip);
    next();
  };
}
