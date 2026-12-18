import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface PublicSiteStats {
  totalPv: number;
  totalUv: number;
  todayPv: number;
  todayUv: number;
  totalChats: number;
}

export interface ChatAuditEntry {
  id: string;
  timestamp: string;
  visitorId: string;
  mode?: string;
  question: string;
  hitCount: number;
  topTopics: string[];
  retrievalMs: number;
  totalMs: number;
  status: 'ok' | 'error';
}

export interface DailyTrendPoint {
  date: string;
  pv: number;
  uv: number;
  chats: number;
  rateLimited: number;
}

export interface AdminAnalyticsSnapshot {
  summary: PublicSiteStats & {
    todayChats: number;
    totalRateLimited: number;
    todayRateLimited: number;
    dailyGlobalMax: number;
  };
  trend7d: DailyTrendPoint[];
  recentChats: ChatAuditEntry[];
}

export interface RecordChatInput {
  clientIp: string;
  mode?: string;
  question: string;
  hitCount: number;
  topTopics: string[];
  retrievalMs: number;
  totalMs: number;
  status: 'ok' | 'error';
}

interface DailyBucket {
  pv: number;
  uvHashes: string[];
  chats: number;
  rateLimited: number;
}

interface PersistedAnalytics {
  version: 1;
  salt: string;
  totalPv: number;
  totalChats: number;
  totalRateLimited: number;
  uniqueVisitors: string[];
  daily: Record<string, DailyBucket>;
  recentChats: ChatAuditEntry[];
}

export interface AnalyticsOptions {
  now?: () => Date;
  salt?: string;
  maxRecentChats?: number;
}

const MAX_RETAINED_DAYS = 30;
const MAX_UNIQUE_VISITORS = 50000;
const DEFAULT_MAX_RECENT_CHATS = 100;

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function emptyDailyBucket(): DailyBucket {
  return { pv: 0, uvHashes: [], chats: 0, rateLimited: 0 };
}

function createInitialState(salt: string): PersistedAnalytics {
  return {
    version: 1,
    salt,
    totalPv: 0,
    totalChats: 0,
    totalRateLimited: 0,
    uniqueVisitors: [],
    daily: {},
    recentChats: [],
  };
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function normalizePersistedState(
  parsed: Partial<PersistedAnalytics>,
  fallbackSalt: string
): PersistedAnalytics {
  const salt = typeof parsed.salt === 'string' && parsed.salt ? parsed.salt : fallbackSalt;
  const daily =
    typeof parsed.daily === 'object' && parsed.daily !== null ? parsed.daily : {};
  return {
    version: 1,
    salt,
    totalPv: asNumber(parsed.totalPv),
    totalChats: asNumber(parsed.totalChats),
    totalRateLimited: asNumber(parsed.totalRateLimited),
    uniqueVisitors: asArray<string>(parsed.uniqueVisitors),
    daily,
    recentChats: asArray<ChatAuditEntry>(parsed.recentChats),
  };
}

function readPersistedState(filePath: string, fallbackSalt: string): PersistedAnalytics {
  if (!fs.existsSync(filePath)) return createInitialState(fallbackSalt);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PersistedAnalytics>;
    if (typeof parsed !== 'object' || parsed === null) return createInitialState(fallbackSalt);
    return normalizePersistedState(parsed, fallbackSalt);
  } catch {
    return createInitialState(fallbackSalt);
  }
}

function addUniqueCapped(list: string[], value: string, maxSize: number): void {
  if (list.includes(value)) return;
  list.push(value);
  if (list.length > maxSize) list.shift();
}

function pruneOldDays(daily: Record<string, DailyBucket>): void {
  const keys = Object.keys(daily).sort();
  while (keys.length > MAX_RETAINED_DAYS) {
    const oldest = keys.shift();
    if (oldest) delete daily[oldest];
  }
}

function last7DayKeys(now: Date): string[] {
  const days: string[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(now.getTime() - offset * 86400 * 1000);
    days.push(formatUtcDay(d));
  }
  return days;
}

function toTrendPoint(date: string, bucket: DailyBucket | undefined): DailyTrendPoint {
  if (!bucket) return { date, pv: 0, uv: 0, chats: 0, rateLimited: 0 };
  return {
    date,
    pv: bucket.pv,
    uv: bucket.uvHashes.length,
    chats: bucket.chats,
    rateLimited: bucket.rateLimited,
  };
}

export class AnalyticsStore {
  private readonly filePath: string;
  private readonly now: () => Date;
  private readonly maxRecentChats: number;
  private state: PersistedAnalytics;

  constructor(cacheDir: string, options: AnalyticsOptions = {}) {
    this.filePath = path.join(cacheDir, 'analytics.json');
    this.now = options.now ?? (() => new Date());
    this.maxRecentChats = options.maxRecentChats ?? DEFAULT_MAX_RECENT_CHATS;
    const defaultSalt = options.salt ?? crypto.randomBytes(16).toString('hex');
    this.state = readPersistedState(this.filePath, defaultSalt);
  }

  private hashVisitor(clientIp: string): string {
    return crypto
      .createHash('sha256')
      .update(`${this.state.salt}:${clientIp}`)
      .digest('hex')
      .slice(0, 10);
  }

  private ensureTodayBucket(): DailyBucket {
    const dayKey = formatUtcDay(this.now());
    if (!this.state.daily[dayKey]) {
      this.state.daily[dayKey] = emptyDailyBucket();
      pruneOldDays(this.state.daily);
    }
    return this.state.daily[dayKey];
  }

  flush(): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Ignore non-writable cache directory gracefully
    }
  }

  recordVisit(clientIp: string): void {
    const visitorId = this.hashVisitor(clientIp);
    const bucket = this.ensureTodayBucket();
    this.state.totalPv += 1;
    bucket.pv += 1;
    addUniqueCapped(this.state.uniqueVisitors, visitorId, MAX_UNIQUE_VISITORS);
    addUniqueCapped(bucket.uvHashes, visitorId, MAX_UNIQUE_VISITORS);
    this.flush();
  }

  recordChat(input: RecordChatInput): void {
    const bucket = this.ensureTodayBucket();
    const nowDate = this.now();
    this.state.totalChats += 1;
    bucket.chats += 1;

    const entry: ChatAuditEntry = {
      id: `${nowDate.getTime().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      timestamp: nowDate.toISOString(),
      visitorId: this.hashVisitor(input.clientIp),
      ...(input.mode ? { mode: input.mode } : {}),
      question: input.question.slice(0, 240),
      hitCount: input.hitCount,
      topTopics: input.topTopics.slice(0, 3),
      retrievalMs: Math.max(0, Math.round(input.retrievalMs)),
      totalMs: Math.max(0, Math.round(input.totalMs)),
      status: input.status,
    };
    this.state.recentChats.unshift(entry);
    if (this.state.recentChats.length > this.maxRecentChats) {
      this.state.recentChats.length = this.maxRecentChats;
    }
    this.flush();
  }

  recordRateLimit(): void {
    const bucket = this.ensureTodayBucket();
    this.state.totalRateLimited += 1;
    bucket.rateLimited += 1;
    this.flush();
  }

  getPublicStats(): PublicSiteStats {
    const today = this.state.daily[formatUtcDay(this.now())] ?? emptyDailyBucket();
    return {
      totalPv: this.state.totalPv,
      totalUv: this.state.uniqueVisitors.length,
      todayPv: today.pv,
      todayUv: today.uvHashes.length,
      totalChats: this.state.totalChats,
    };
  }

  getAdminSnapshot(dailyGlobalMax: number): AdminAnalyticsSnapshot {
    const nowDate = this.now();
    const today = this.state.daily[formatUtcDay(nowDate)] ?? emptyDailyBucket();
    const trend7d = last7DayKeys(nowDate).map((date) => toTrendPoint(date, this.state.daily[date]));

    return {
      summary: {
        ...this.getPublicStats(),
        todayChats: today.chats,
        totalRateLimited: this.state.totalRateLimited,
        todayRateLimited: today.rateLimited,
        dailyGlobalMax,
      },
      trend7d,
      recentChats: [...this.state.recentChats],
    };
  }
}
