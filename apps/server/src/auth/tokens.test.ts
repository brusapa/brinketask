import { describe, expect, it } from 'vitest';
import { hashToken, isTokenShaped, randomToken, safeEqual } from './tokens.js';

describe('tokens', () => {
  it('generates 256-bit base64url tokens', () => {
    const token = randomToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(isTokenShaped(token)).toBe(true);
    expect(randomToken()).not.toBe(token);
  });

  it('rejects values that are not token-shaped', () => {
    for (const value of [undefined, '', 'short', `${randomToken()}x`, 'a'.repeat(42) + '!']) {
      expect(isTokenShaped(value)).toBe(false);
    }
  });

  it('hashes deterministically without revealing the token', () => {
    const token = randomToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toContain(token);
  });

  it('compares strings', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
