import { describe, expect, it } from 'vitest';
import { createClientIpResolver, parseTrustedProxies } from './client-ip.js';

describe('parseTrustedProxies', () => {
  it('accepts IPs and CIDR ranges separated by commas or spaces', () => {
    expect(parseTrustedProxies('127.0.0.1, 198.51.100.0/24 ::1  2001:db8::/32')).toEqual({
      entries: ['127.0.0.1', '198.51.100.0/24', '::1', '2001:db8::/32'],
    });
    expect(parseTrustedProxies('')).toEqual({ entries: [] });
  });

  it.each([
    'localhost',
    '198.51.100.0/33',
    '::1/129',
    '198.51.100.1/24/1',
    '198.51.100.0/x',
    '300.0.0.1',
    'fe80::1%eth0',
    'fe80::%eth0/64',
  ])('rejects %j', (value) => {
    expect(parseTrustedProxies(value)).toHaveProperty('error');
  });
});

describe('createClientIpResolver', () => {
  it('ignores X-Forwarded-For when nobody is trusted', () => {
    const resolve = createClientIpResolver([]);
    expect(resolve('192.0.2.10', '203.0.113.7')).toBe('192.0.2.10');
  });

  it('ignores X-Forwarded-For from an untrusted peer', () => {
    const resolve = createClientIpResolver(['127.0.0.1']);
    expect(resolve('192.0.2.10', '203.0.113.7')).toBe('192.0.2.10');
  });

  it('uses the last untrusted hop behind trusted proxies', () => {
    const resolve = createClientIpResolver(['127.0.0.1', '198.51.100.0/24']);
    // A client-supplied (spoofed) first entry is skipped: only the hops proxies appended count.
    expect(resolve('127.0.0.1', '192.0.2.99, 203.0.113.7, 198.51.100.3')).toBe('203.0.113.7');
    expect(resolve('::ffff:127.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
  });

  it('falls back to the left-most hop when every hop is trusted', () => {
    const resolve = createClientIpResolver(['198.51.100.0/24']);
    expect(resolve('198.51.100.1', '198.51.100.3, 198.51.100.2')).toBe('198.51.100.3');
  });

  it('stops at a malformed hop', () => {
    const resolve = createClientIpResolver(['127.0.0.1']);
    expect(resolve('127.0.0.1', 'garbage')).toBe('127.0.0.1');
  });

  it('supports IPv6', () => {
    const resolve = createClientIpResolver(['::1']);
    expect(resolve('::1', '2001:db8::5')).toBe('2001:db8::5');
  });

  it('strips IPv6 zone ids, which the Postgres inet column rejects', () => {
    const resolve = createClientIpResolver(['::1']);
    expect(resolve('fe80::1%eth0', undefined)).toBe('fe80::1');
    expect(resolve('fe80::1%25eth0', undefined)).toBe('fe80::1');
    expect(resolve('::1%lo', 'fe80::2%eth1')).toBe('fe80::2');
    expect(resolve('::1', '2001:db8::5, fe80::3%2')).toBe('fe80::3');
    // A zone id never makes an invalid address valid.
    expect(resolve('nonsense%eth0', undefined)).toBeNull();
    expect(resolve('192.0.2.1%eth0', undefined)).toBeNull();
    expect(resolve('192.0.2.1%bad:port', undefined)).toBeNull();
    expect(resolve('fe80::1%', undefined)).toBeNull();
    // Malformed zoned hops end traversal rather than supplying an address or letting it continue.
    expect(resolve('::1', '203.0.113.7, 192.0.2.1%bad:port')).toBe('::1');
    expect(resolve('::1', '203.0.113.7, fe80::1%')).toBe('::1');
  });

  it('returns null without a valid remote address', () => {
    const resolve = createClientIpResolver([]);
    expect(resolve(undefined, undefined)).toBeNull();
    expect(resolve('not-an-ip', undefined)).toBeNull();
  });
});
