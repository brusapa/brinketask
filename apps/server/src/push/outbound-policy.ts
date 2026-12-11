import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export interface ValidatedEndpoint {
  readonly url: URL;
  readonly hostname: string;
  readonly port: number;
  readonly address: string;
  readonly family: 4 | 6;
}

export type EndpointSyntaxResult =
  { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string };

export type EndpointValidationResult =
  | { readonly ok: true; readonly target: ValidatedEndpoint }
  | { readonly ok: false; readonly reason: string };

export interface OutboundPolicy {
  readonly allowHttp: boolean;
  validateEndpointSyntax(endpoint: string): EndpointSyntaxResult;
  resolveAndValidate(endpoint: string): Promise<EndpointValidationResult>;
}

function ipv4ToUint32(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

const DISALLOWED_IPV4_CIDRS: readonly (readonly [number, number])[] = [
  // [network uint32, mask uint32]
  [0x00000000, 0xff000000], // 0.0.0.0/8 (this network / unspecified)
  [0x0a000000, 0xff000000], // 10.0.0.0/8 (RFC 1918 private)
  [0x64400000, 0xffc00000], // 100.64.0.0/10 (RFC 6598 CGNAT)
  [0x7f000000, 0xff000000], // 127.0.0.0/8 (loopback)
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 (link-local / metadata)
  [0xac100000, 0xfff00000], // 172.16.0.0/12 (RFC 1918 private)
  [0xc0000000, 0xffffff00], // 192.0.0.0/24 (IETF protocol assignments)
  [0xc0000200, 0xffffff00], // 192.0.2.0/24 (TEST-NET-1)
  [0xc0586300, 0xffffff00], // 192.88.99.0/24 (6to4 relay anycast)
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16 (RFC 1918 private)
  [0xc6120000, 0xfffe0000], // 198.18.0.0/15 (benchmarking)
  [0xc6336400, 0xffffff00], // 198.51.100.0/24 (TEST-NET-2)
  [0xcb007100, 0xffffff00], // 203.0.113.0/24 (TEST-NET-3)
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 (multicast)
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 (reserved & broadcast 255.255.255.255)
];

function isDisallowedIpv4Uint32(addr: number): boolean {
  for (const [network, mask] of DISALLOWED_IPV4_CIDRS) {
    if ((addr & mask) >>> 0 === network) return true;
  }
  return false;
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (ip.includes('%')) return null;
  if (isIP(ip) !== 6) return null;

  let normalized = ip.toLowerCase();
  // Convert trailing embedded IPv4 dotted-quad (e.g. ::ffff:127.0.0.1) into two 16-bit hextets.
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = ipv4ToUint32(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const groups = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function inIpv6Prefix(addr: bigint, prefixHex: string, prefixLen: number): boolean {
  const prefix = ipv6ToBigInt(prefixHex);
  if (prefix === null) return false;
  const shift = BigInt(128 - prefixLen);
  return addr >> shift === prefix >> shift;
}

const DISALLOWED_GLOBAL_IPV6_PREFIXES: readonly (readonly [string, number])[] = [
  ['2001::', 32], // Teredo
  ['2001:2::', 48], // Benchmarking
  ['2001:10::', 28], // ORCHID
  ['2001:20::', 28], // ORCHIDv2
  ['2001:db8::', 32], // Documentation (RFC 3849)
  ['2002::', 16], // 6to4 (can embed private IPv4)
  ['3fff::', 20], // Documentation (RFC 9637)
];

/**
 * Returns `true` when `ip` is not a globally routable public unicast IPv4 or IPv6 address
 * (rejecting loopback, private, link-local, CGNAT, multicast, ULA, reserved, documentation,
 * NAT64, Teredo, 6to4, zone-scoped IPv6, and disallowed IPv4-mapped IPv6 addresses).
 */
export function isDisallowedIp(rawIp: string): boolean {
  const ip = rawIp.trim();
  if (ip.length === 0 || ip.includes('%')) return true;

  const family = isIP(ip);
  if (family === 4) {
    const v4 = ipv4ToUint32(ip);
    return v4 === null || isDisallowedIpv4Uint32(v4);
  }
  if (family === 6) {
    const v6 = ipv6ToBigInt(ip);
    if (v6 === null) return true;

    // IPv4-mapped IPv6 (::ffff:0:0/96): validate embedded IPv4 address.
    if (inIpv6Prefix(v6, '::ffff:0:0', 96)) {
      const embeddedV4 = Number(v6 & 0xffffffffn) >>> 0;
      return isDisallowedIpv4Uint32(embeddedV4);
    }

    // Only IANA Global Unicast (2000::/3) is permitted; this rejects ::/128, ::1/128, ::/96,
    // 64:ff9b::/96, 100::/64, fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10, ff00::/8, etc.
    if (!inIpv6Prefix(v6, '2000::', 3)) {
      return true;
    }

    for (const [prefix, len] of DISALLOWED_GLOBAL_IPV6_PREFIXES) {
      if (inIpv6Prefix(v6, prefix, len)) return true;
    }
    return false;
  }
  return true;
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

async function defaultDnsLookup(hostname: string): Promise<readonly ResolvedAddress[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records
    .filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family }));
}

/**
 * Production outbound policy for Web Push delivery (DECISIONS.md, approved 2026-12-11):
 * - `https://` only, no embedded credentials, no hostname allowlist;
 * - resolves the host and rejects loopback, private, link-local, reserved, multicast, and
 *   unique-local IPv4/IPv6 addresses (including IPv4-mapped IPv6);
 * - returns the validated IP address so the HTTP client connects directly without re-resolving.
 */
export function createDefaultOutboundPolicy(options?: {
  readonly lookup?: DnsLookupFn | undefined;
}): OutboundPolicy {
  const lookup = options?.lookup ?? defaultDnsLookup;

  function validateEndpointSyntax(endpoint: string): EndpointSyntaxResult {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return { ok: false, reason: 'invalid_url' };
    }
    if (url.protocol !== 'https:') {
      return { ok: false, reason: 'https_required' };
    }
    if (url.username !== '' || url.password !== '') {
      return { ok: false, reason: 'credentials_not_allowed' };
    }
    if (!url.hostname) {
      return { ok: false, reason: 'missing_hostname' };
    }
    return { ok: true, url };
  }

  async function resolveAndValidate(endpoint: string): Promise<EndpointValidationResult> {
    const syntax = validateEndpointSyntax(endpoint);
    if (!syntax.ok) return syntax;

    const { url } = syntax;
    const rawHost = stripIpv6Brackets(url.hostname);
    const port = url.port !== '' ? Number(url.port) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, reason: 'invalid_port' };
    }

    const literalFamily = isIP(rawHost);
    if (literalFamily === 4 || literalFamily === 6) {
      if (isDisallowedIp(rawHost)) {
        return { ok: false, reason: 'disallowed_ip' };
      }
      return {
        ok: true,
        target: {
          url,
          hostname: rawHost,
          port,
          address: rawHost,
          family: literalFamily,
        },
      };
    }

    let records: readonly ResolvedAddress[];
    try {
      records = await lookup(rawHost);
    } catch {
      return { ok: false, reason: 'dns_resolution_failed' };
    }

    if (records.length === 0) {
      return { ok: false, reason: 'dns_resolution_empty' };
    }

    for (const record of records) {
      if (isDisallowedIp(record.address)) {
        return { ok: false, reason: 'disallowed_ip' };
      }
    }

    const chosen = records[0]!;
    return {
      ok: true,
      target: {
        url,
        hostname: rawHost,
        port,
        address: chosen.address,
        family: chosen.family,
      },
    };
  }

  return {
    allowHttp: false,
    validateEndpointSyntax,
    resolveAndValidate,
  };
}
