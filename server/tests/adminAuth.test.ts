import { describe, expect, it } from 'vitest';
import { extractBearerToken, verifyAdminToken } from '../src/adminAuth.js';

describe('adminAuth', () => {
  it('extracts Bearer tokens case-insensitively and ignores malformed headers', () => {
    expect(extractBearerToken(undefined)).toBe('');
    expect(extractBearerToken('Basic abc')).toBe('');
    expect(extractBearerToken('Bearer my-secret-token')).toBe('my-secret-token');
    expect(extractBearerToken('bearer   spaced-token  ')).toBe('spaced-token');
  });

  it('returns disabled when ADMIN_TOKEN is blank, unauthorized on mismatch, and ok on match', () => {
    expect(verifyAdminToken('', 'Bearer anything')).toBe('disabled');
    expect(verifyAdminToken('   ', 'Bearer anything')).toBe('disabled');
    expect(verifyAdminToken('secret-123', undefined)).toBe('unauthorized');
    expect(verifyAdminToken('secret-123', 'Bearer short')).toBe('unauthorized');
    expect(verifyAdminToken('secret-123', 'Bearer secret-999')).toBe('unauthorized');
    expect(verifyAdminToken('secret-123', 'Bearer secret-123')).toBe('ok');
  });
});
