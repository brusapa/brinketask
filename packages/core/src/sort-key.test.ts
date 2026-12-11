import { describe, expect, it } from 'vitest';
import { generateKeyBetween, generateNKeysBetween, isValidFractionalKey } from './sort-key.js';

describe('sort-key (fractional indexing)', () => {
  it('generates a0 as the first key', () => {
    expect(generateKeyBetween(null, null)).toBe('a0');
    expect(isValidFractionalKey('a0')).toBe(true);
  });

  it('appends strictly increasing keys across base-62 and length boundaries', () => {
    let prev = generateKeyBetween(null, null);
    for (let i = 0; i < 200; i++) {
      const next = generateKeyBetween(prev, null);
      expect(prev < next).toBe(true);
      expect(isValidFractionalKey(next)).toBe(true);
      prev = next;
    }
  });

  it('prepends strictly decreasing keys across zero boundary', () => {
    let next = generateKeyBetween(null, null);
    for (let i = 0; i < 200; i++) {
      const prev = generateKeyBetween(null, next);
      expect(prev < next).toBe(true);
      expect(isValidFractionalKey(prev)).toBe(true);
      next = prev;
    }
  });

  it('inserts repeatedly between two adjacent keys without collision', () => {
    let lo = 'a0';
    const hi = 'a1';
    for (let i = 0; i < 100; i++) {
      const mid = generateKeyBetween(lo, hi);
      expect(lo < mid).toBe(true);
      expect(mid < hi).toBe(true);
      expect(isValidFractionalKey(mid)).toBe(true);
      lo = mid;
    }
  });

  it('generates N balanced keys between bounds', () => {
    const keys = generateNKeysBetween('a0', 'a1', 25);
    expect(keys).toHaveLength(25);
    for (let i = 0; i < keys.length; i++) {
      expect('a0' < keys[i]!).toBe(true);
      expect(keys[i]! < 'a1').toBe(true);
      if (i > 0) {
        expect(keys[i - 1]! < keys[i]!).toBe(true);
      }
    }
  });

  it('generates N keys unbounded', () => {
    const keys = generateNKeysBetween(null, null, 10);
    expect(keys).toHaveLength(10);
    expect(keys[0]).toBe('a0');
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i - 1]! < keys[i]!).toBe(true);
    }
  });

  it('rejects reversed bounds and invalid keys', () => {
    expect(() => generateKeyBetween('a1', 'a0')).toThrow(RangeError);
    expect(() => generateKeyBetween('a0', 'a0')).toThrow(RangeError);
    expect(isValidFractionalKey('')).toBe(false);
    expect(isValidFractionalKey('a00')).toBe(false);
    expect(isValidFractionalKey('1a')).toBe(false);
  });
});
