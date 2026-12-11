import { describe, expect, it } from 'vitest';
import { createClientIpResolver, parseTrustedProxies } from './client-ip.js';

describe('parseTrustedProxies', () => {
  it('accepts IPs and CIDR ranges separated by commas or spaces', () => {
    expect(parseTrustedProxies('127.0.0.1, 10.0.0.0/8 ::1  fd00::/8')).toEqual({
      entries: ['127.0.0.1', '10.0.0.0/8', '::1', 'fd00::/8'],
    });
    expect(parseTrustedProxies('')).toEqual({ entries: [] });
  });

  it.each(['localhost', '10.0.0.0/33', '::1/129', '10.0.0.1/8/1', '10.0.0.0/x', '300.0.0.1'])(
    'rejects %j',
    (value) => {
      expect(parseTrustedProxies(value)).toHaveProperty('error');
    },
  );
});

describe('createClientIpResolver', () => {
  it('ignores X-Forwarded-For when nobody is trusted', () => {
    const resolve = createClientIpResolver([]);
    expect(resolve('192.0.2.10', '198.51.100.7')).toBe('192.0.2.10');
  });

  it('ignores X-Forwarded-For from an untrusted peer', () => {
    const resolve = createClientIpResolver(['127.0.0.1']);
    expect(resolve('192.0.2.10', '198.51.100.7')).toBe('192.0.2.10');
  });

  it('uses the last untrusted hop behind trusted proxies', () => {
    const resolve = createClientIpResolver(['127.0.0.1', '10.0.0.0/8']);
    // A client-supplied (spoofed) first entry is skipped: only the hops proxies appended count.
    expect(resolve('127.0.0.1', '203.0.113.9, 198.51.100.7, 10.1.2.3')).toBe('198.51.100.7');
    expect(resolve('::ffff:127.0.0.1', '198.51.100.7')).toBe('198.51.100.7');
  });

  it('falls back to the left-most hop when every hop is trusted', () => {
    const resolve = createClientIpResolver(['10.0.0.0/8']);
    expect(resolve('10.0.0.1', '10.0.0.3, 10.0.0.2')).toBe('10.0.0.3');
  });

  it('stops at a malformed hop', () => {
    const resolve = createClientIpResolver(['127.0.0.1']);
    expect(resolve('127.0.0.1', 'garbage')).toBe('127.0.0.1');
  });

  it('supports IPv6', () => {
    const resolve = createClientIpResolver(['::1']);
    expect(resolve('::1', '2001:db8::5')).toBe('2001:db8::5');
  });

  it('returns null without a valid remote address', () => {
    const resolve = createClientIpResolver([]);
    expect(resolve(undefined, undefined)).toBeNull();
    expect(resolve('not-an-ip', undefined)).toBeNull();
  });
});
