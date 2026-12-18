import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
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

export function createRateLimiter(
  windowMs: number,
  maxRequests: number,
  nowFn: () => number = Date.now
) {
  const buckets = new Map<string, Bucket>();

  const cleanupTimer = setInterval(() => {
    pruneBuckets(buckets, nowFn() - windowMs);
  }, Math.max(windowMs, 60000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = extractClientIp(req);
    const now = nowFn();
    const cutoff = now - windowMs;
    const bucket = buckets.get(ip) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= maxRequests) {
      res.status(429).json({ error: '请求太快啦，稍微歇几秒再聊。' });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(ip, bucket);
    next();
  };
}
