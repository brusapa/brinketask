import { describe, expect, it, vi } from 'vitest';
import { createDefaultOutboundPolicy, isDisallowedIp } from './outbound-policy.js';

describe('isDisallowedIp', () => {
  const disallowedTable: readonly (readonly [string, string])[] = [
    // IPv4 unspecified / loopback / private / link-local / CGNAT / multicast / reserved / test
    ['0.0.0.0', 'IPv4 unspecified'],
    ['0.255.255.255', 'IPv4 this network'],
    ['10.0.0.1', 'IPv4 RFC 1918 10/8'],
    ['10.255.255.254', 'IPv4 RFC 1918 10/8 upper'],
    ['100.64.0.1', 'IPv4 CGNAT'],
    ['100.127.255.254', 'IPv4 CGNAT upper'],
    ['127.0.0.1', 'IPv4 loopback'],
    ['127.255.255.254', 'IPv4 loopback range'],
    ['169.254.169.254', 'IPv4 link-local / cloud metadata'],
    ['169.254.0.1', 'IPv4 link-local'],
    ['172.16.0.1', 'IPv4 RFC 1918 172.16/12'],
    ['172.31.255.254', 'IPv4 RFC 1918 172.16/12 upper'],
    ['192.0.0.1', 'IPv4 IETF protocol'],
    ['192.0.2.1', 'IPv4 TEST-NET-1'],
    ['192.88.99.1', 'IPv4 6to4 relay'],
    ['192.168.0.1', 'IPv4 RFC 1918 192.168/16'],
    ['192.168.255.254', 'IPv4 RFC 1918 192.168/16 upper'],
    ['198.18.0.1', 'IPv4 benchmarking'],
    ['198.19.255.254', 'IPv4 benchmarking upper'],
    ['198.51.100.1', 'IPv4 TEST-NET-2'],
    ['203.0.113.1', 'IPv4 TEST-NET-3'],
    ['224.0.0.1', 'IPv4 multicast'],
    ['239.255.255.255', 'IPv4 multicast upper'],
    ['240.0.0.1', 'IPv4 reserved'],
    ['255.255.255.255', 'IPv4 broadcast'],
    // IPv6 unspecified / loopback / ULA / link-local / multicast / reserved / special
    ['::', 'IPv6 unspecified'],
    ['::1', 'IPv6 loopback'],
    ['::127.0.0.1', 'IPv6 IPv4-compatible loopback'],
    ['::ffff:127.0.0.1', 'IPv4-mapped IPv6 loopback'],
    ['::ffff:7f00:1', 'IPv4-mapped IPv6 loopback (hex)'],
    ['::ffff:10.0.0.1', 'IPv4-mapped IPv6 RFC 1918 10/8'],
    ['::ffff:172.16.0.1', 'IPv4-mapped IPv6 RFC 1918 172.16/12'],
    ['::ffff:192.168.1.1', 'IPv4-mapped IPv6 RFC 1918 192.168/16'],
    ['::ffff:169.254.169.254', 'IPv4-mapped IPv6 link-local'],
    ['::ffff:0.0.0.0', 'IPv4-mapped IPv6 unspecified'],
    ['::ffff:224.0.0.1', 'IPv4-mapped IPv6 multicast'],
    ['::ffff:0:10.0.0.1', 'IPv4-translated IPv6'],
    ['64:ff9b::127.0.0.1', 'NAT64 well-known prefix'],
    ['100::1', 'IPv6 discard-only'],
    ['2001::1', 'IPv6 Teredo'],
    ['2001:2::1', 'IPv6 benchmarking'],
    ['2001:db8::1', 'IPv6 documentation (RFC 3849)'],
    ['2002:c0a8:0101::1', 'IPv6 6to4'],
    ['3fff::', 'IPv6 documentation first address (RFC 9637 3fff::/20)'],
    ['3fff::1', 'IPv6 documentation inside (RFC 9637 3fff::/20)'],
    ['3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff', 'IPv6 documentation last address (RFC 9637)'],
    ['fc00::1', 'IPv6 unique-local fc00::/7'],
    ['fd12:3456:789a::1', 'IPv6 unique-local fd00::/8'],
    ['fe80::1', 'IPv6 link-local'],
    ['febf::1', 'IPv6 link-local upper'],
    ['fe80::1%eth0', 'IPv6 link-local with zone ID'],
    ['fec0::1', 'IPv6 deprecated site-local'],
    ['ff02::1', 'IPv6 multicast'],
    ['not-an-ip', 'non-IP string'],
    ['', 'empty string'],
  ];

  it.each(disallowedTable)('rejects %s (%s)', (ip) => {
    expect(isDisallowedIp(ip)).toBe(true);
  });

  const allowedTable: readonly (readonly [string, string])[] = [
    ['1.1.1.1', 'public IPv4 Cloudflare'],
    ['8.8.8.8', 'public IPv4 Google'],
    ['93.184.216.34', 'public IPv4'],
    ['172.15.255.255', 'IPv4 just below 172.16/12'],
    ['172.32.0.1', 'IPv4 just above 172.16/12'],
    ['100.63.255.255', 'IPv4 just below CGNAT'],
    ['100.128.0.1', 'IPv4 just above CGNAT'],
    ['192.167.255.255', 'IPv4 just below 192.168/16'],
    ['192.169.0.1', 'IPv4 just above 192.168/16'],
    ['2606:4700:4700::1111', 'public IPv6'],
    ['2001:4860:4860::8888', 'public IPv6 Google'],
    ['3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'IPv6 just below RFC 9637 3fff::/20'],
    ['3fff:1000::', 'IPv6 just above RFC 9637 3fff::/20'],
    ['::ffff:93.184.216.34', 'IPv4-mapped public IPv4'],
  ];

  it.each(allowedTable)('allows %s (%s)', (ip) => {
    expect(isDisallowedIp(ip)).toBe(false);
  });
});

describe('createDefaultOutboundPolicy', () => {
  it('refuses non-https schemes and credentials in URLs', async () => {
    const policy = createDefaultOutboundPolicy({
      lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
    });

    expect(await policy.resolveAndValidate('http://push.example.com/sub')).toEqual({
      ok: false,
      reason: 'https_required',
    });
    expect(await policy.resolveAndValidate('file:///etc/passwd')).toEqual({
      ok: false,
      reason: 'https_required',
    });
    expect(await policy.resolveAndValidate('https://user:pass@push.example.com/sub')).toEqual({
      ok: false,
      reason: 'credentials_not_allowed',
    });
    expect(await policy.resolveAndValidate('not a url')).toEqual({
      ok: false,
      reason: 'invalid_url',
    });
  });

  it('allows arbitrary https hostnames when DNS resolves exclusively to public IPs', async () => {
    const lookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const policy = createDefaultOutboundPolicy({ lookup });

    const result = await policy.resolveAndValidate('https://custom-unifiedpush.example/push/abc');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.address).toBe('93.184.216.34');
      expect(result.target.family).toBe(4);
      expect(result.target.hostname).toBe('custom-unifiedpush.example');
      expect(result.target.port).toBe(443);
    }
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('rejects hostnames if ANY resolved address is private or loopback', async () => {
    const policy = createDefaultOutboundPolicy({
      lookup: vi.fn().mockResolvedValue([
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    });
    expect(await policy.resolveAndValidate('https://dual-homed.example/push')).toEqual({
      ok: false,
      reason: 'disallowed_ip',
    });
  });

  it('rejects literal private/loopback IPv4, IPv6, and obfuscated IPv4 URLs without DNS', async () => {
    const lookup = vi.fn();
    const policy = createDefaultOutboundPolicy({ lookup });

    for (const endpoint of [
      'https://127.0.0.1/push',
      'https://2130706433/push', // decimal 127.0.0.1 normalized by WHATWG URL
      'https://0x7f000001/push', // hex 127.0.0.1 normalized by WHATWG URL
      'https://[::1]/push',
      'https://[::ffff:127.0.0.1]/push',
      'https://[fe80::1]/push',
      'https://[fc00::1]/push',
      'https://169.254.169.254/latest/meta-data',
    ]) {
      expect(await policy.resolveAndValidate(endpoint)).toEqual({
        ok: false,
        reason: 'disallowed_ip',
      });
    }
    expect(lookup).not.toHaveBeenCalled();
  });
});
