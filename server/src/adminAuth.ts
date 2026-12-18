import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type AdminAuthResult = 'disabled' | 'unauthorized' | 'ok';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractBearerToken(headerValue: string | undefined): string {
  if (!headerValue) return '';
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : '';
}

export function verifyAdminToken(expectedToken: string, headerValue: string | undefined): AdminAuthResult {
  const expected = expectedToken.trim();
  if (!expected) return 'disabled';
  const provided = extractBearerToken(headerValue);
  if (!provided || !safeEqual(provided, expected)) return 'unauthorized';
  return 'ok';
}

export function createAdminAuthMiddleware(expectedToken: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = verifyAdminToken(expectedToken, req.headers.authorization);
    if (result === 'disabled') {
      res.status(503).json({ error: '管理后台未启用（请在 .env 中配置 ADMIN_TOKEN）' });
      return;
    }
    if (result === 'unauthorized') {
      res.status(401).json({ error: '管理口令无效或已过期' });
      return;
    }
    next();
  };
}
