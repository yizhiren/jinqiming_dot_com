import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnalyticsStore } from '../src/analytics.js';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pdt-analytics-'));
}

describe('AnalyticsStore', () => {
  it('tracks visits, deduplicates UV per day and overall, and persists across restarts', () => {
    const dir = makeTmpDir();
    try {
      const store = new AnalyticsStore(dir, {
        now: () => new Date('2026-12-18T10:00:00.000Z'),
        salt: 'test-salt',
      });
      store.recordVisit('203.0.113.10');
      store.recordVisit('203.0.113.10');
      store.recordVisit('203.0.113.11');
      store.flush();

      expect(store.getPublicStats()).toEqual({
        totalPv: 3,
        totalUv: 2,
        todayPv: 3,
        todayUv: 2,
        totalChats: 0,
      });

      // Reload from disk in a fresh instance
      const reloaded = new AnalyticsStore(dir, {
        now: () => new Date('2026-12-18T12:00:00.000Z'),
        salt: 'test-salt',
      });
      expect(reloaded.getPublicStats()).toEqual({
        totalPv: 3,
        totalUv: 2,
        todayPv: 3,
        todayUv: 2,
        totalChats: 0,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records chat logs, rate limits, 7-day trend, and caps recent logs to 100 entries', () => {
    const dir = makeTmpDir();
    try {
      let currentIso = '2026-12-17T08:00:00.000Z';
      const store = new AnalyticsStore(dir, {
        now: () => new Date(currentIso),
        salt: 'salt-1',
        maxRecentChats: 3,
      });

      store.recordVisit('198.51.100.1');
      store.recordChat({
        clientIp: '198.51.100.1',
        question: '第一条提问',
        hitCount: 2,
        topTopics: ['自我介绍'],
        retrievalMs: 12,
        totalMs: 420,
        status: 'ok',
      });
      store.recordRateLimit();

      currentIso = '2026-12-18T09:00:00.000Z';
      for (let i = 2; i <= 5; i++) {
        store.recordChat({
          clientIp: '198.51.100.2',
          question: `第${i}条提问`,
          hitCount: 3,
          topTopics: [`主题${i}`],
          retrievalMs: 20,
          totalMs: 500,
          status: i === 5 ? 'error' : 'ok',
        });
      }

      const snap = store.getAdminSnapshot(500);
      expect(snap.summary.totalPv).toBe(1);
      expect(snap.summary.totalChats).toBe(5);
      expect(snap.summary.todayChats).toBe(4);
      expect(snap.summary.totalRateLimited).toBe(1);
      expect(snap.summary.todayRateLimited).toBe(0);
      expect(snap.summary.dailyGlobalMax).toBe(500);
      expect(snap.trend7d.length).toBe(7);
      expect(snap.trend7d[0]).toEqual({ date: '2026-12-12', pv: 0, uv: 0, chats: 0, rateLimited: 0 });
      expect(snap.trend7d[5]).toMatchObject({ date: '2026-12-17', pv: 1, uv: 1, chats: 1, rateLimited: 1 });
      expect(snap.trend7d[6]).toMatchObject({ date: '2026-12-18', pv: 0, uv: 0, chats: 4, rateLimited: 0 });

      // Ring buffer keeps newest first, capped at 3, with hashed visitorId (no raw IP)
      expect(snap.recentChats.length).toBe(3);
      expect(snap.recentChats[0].question).toBe('第5条提问');
      expect(snap.recentChats[0].status).toBe('error');
      expect(snap.recentChats[0].visitorId).not.toContain('198.51.100.2');
      expect(snap.recentChats[2].question).toBe('第3条提问');

      // Clamps negative timings and caps topTopics at 3
      store.recordChat({
        clientIp: '198.51.100.9',
        question: '边界测试',
        hitCount: 4,
        topTopics: ['T1', 'T2', 'T3', 'T4'],
        retrievalMs: -10,
        totalMs: -20,
        status: 'ok',
      });
      const latest = store.getAdminSnapshot(500).recentChats[0];
      expect(latest.topTopics).toEqual(['T1', 'T2', 'T3']);
      expect(latest.retrievalMs).toBe(0);
      expect(latest.totalMs).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers gracefully when analytics cache file is corrupted and prunes days older than 30 days', () => {
    const dir = makeTmpDir();
    try {
      fs.writeFileSync(path.join(dir, 'analytics.json'), '{broken-json', 'utf-8');
      let dayOffset = 0;
      const store = new AnalyticsStore(dir, {
        now: () => new Date(Date.UTC(2026, 10, 1 + dayOffset, 10, 0, 0)),
        salt: 'prune-salt',
      });
      expect(store.getPublicStats().totalPv).toBe(0);

      for (let d = 0; d < 33; d++) {
        dayOffset = d;
        store.recordVisit(`203.0.113.${d}`);
      }
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'analytics.json'), 'utf-8')) as {
        daily: Record<string, unknown>;
      };
      expect(Object.keys(raw.daily).length).toBe(30);

      // Handles null JSON and partial object fields gracefully
      fs.writeFileSync(path.join(dir, 'analytics.json'), 'null', 'utf-8');
      expect(new AnalyticsStore(dir).getPublicStats().totalPv).toBe(0);
      fs.writeFileSync(path.join(dir, 'analytics.json'), '{"totalPv": "bad", "salt": ""}', 'utf-8');
      expect(new AnalyticsStore(dir).getPublicStats().totalPv).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
