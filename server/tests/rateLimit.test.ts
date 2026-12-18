import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { createRateLimiter, extractClientIp, pruneBuckets } from '../src/rateLimit.js';

function makeMockReq(ip: string, forwardedFor?: string): Request {
  return {
    headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    socket: { remoteAddress: ip },
  } as unknown as Request;
}

function makeMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
  } as unknown as Response;
  return { res, getStatus: () => statusCode, getBody: () => jsonBody };
}

describe('extractClientIp', () => {
  it('prefers the first x-forwarded-for IP and falls back to socket address', () => {
    expect(extractClientIp(makeMockReq('10.0.0.1', '1.2.3.4, 5.6.7.8'))).toBe('1.2.3.4');
    expect(extractClientIp(makeMockReq('10.0.0.1'))).toBe('10.0.0.1');
    expect(extractClientIp(makeMockReq(''))).toBe('unknown');
  });
});

describe('createRateLimiter', () => {
  it('blocks requests exceeding the window cap and allows again after window expires', () => {
    let now = 1000;
    const limiter = createRateLimiter(1000, 2, () => now);
    const req = makeMockReq('192.168.1.5');
    let nextCalls = 0;

    limiter(req, makeMockRes().res, () => nextCalls++);
    limiter(req, makeMockRes().res, () => nextCalls++);
    expect(nextCalls).toBe(2);

    const blocked = makeMockRes();
    limiter(req, blocked.res, () => nextCalls++);
    expect(nextCalls).toBe(2);
    expect(blocked.getStatus()).toBe(429);

    now += 1000; // exact boundary ts === cutoff must expire
    limiter(req, makeMockRes().res, () => nextCalls++);
    expect(nextCalls).toBe(3);
  });

  it('prunes expired buckets at and below cutoff while retaining active entries', () => {
    const buckets = new Map([
      ['expired', { timestamps: [100, 500] }],
      ['active', { timestamps: [500, 501] }],
    ]);
    pruneBuckets(buckets, 500);
    expect(buckets.has('expired')).toBe(false);
    expect(buckets.get('active')?.timestamps).toEqual([501]);
  });

  it('runs scheduled background cleanup without evicting active requests', () => {
    vi.useFakeTimers();
    try {
      let now = 1000;
      const limiter = createRateLimiter(120000, 1, () => now);
      const req = makeMockReq('10.1.1.1');
      let passed = 0;
      limiter(req, makeMockRes().res, () => passed++);
      expect(passed).toBe(1);

      // Still inside 120s window: timer fires, must NOT evict active bucket
      now += 60000;
      vi.advanceTimersByTime(120000);
      const blocked = makeMockRes();
      limiter(req, blocked.res, () => passed++);
      expect(blocked.getStatus()).toBe(429);
      expect(passed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
