import { BlockList, isIP } from 'node:net';

/**
 * Parses `BRINKETASK_TRUST_PROXY`: IP addresses and CIDR ranges of trusted reverse proxies,
 * separated by commas or spaces. An empty value trusts nobody (`X-Forwarded-For` is ignored).
 */
export function parseTrustedProxies(value: string): { entries: string[] } | { error: string } {
  const entries = value.split(/[\s,]+/).filter((entry) => entry !== '');
  for (const entry of entries) {
    if (parseEntry(entry) === null) {
      return { error: `invalid IP address or CIDR range: ${JSON.stringify(entry)}` };
    }
  }
  return { entries };
}

interface Entry {
  address: string;
  prefix: number | undefined;
  family: 'ipv4' | 'ipv6';
}

function parseEntry(entry: string): Entry | null {
  const [address = '', prefixText, ...rest] = entry.split('/');
  if (rest.length > 0) return null;
  const version = isIP(address);
  // A zone id (`fe80::1%eth0`) is local to one host's interfaces: meaningless in configuration.
  if (version === 0 || address.includes('%')) return null;
  const family = version === 4 ? 'ipv4' : 'ipv6';
  if (prefixText === undefined) return { address, prefix: undefined, family };
  if (!/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  if (prefix > (version === 4 ? 32 : 128)) return null;
  return { address, prefix, family };
}

/**
 * `::ffff:192.0.2.1` (an IPv4 client on a dual-stack socket) → `192.0.2.1`, and
 * `fe80::1%eth0` → `fe80::1`: `net.isIP` accepts IPv6 zone ids, but the Postgres `inet` column
 * does not, and the zone only names an interface of this host. Zones are stripped only when the
 * complete input validates as IPv6 and the address before `%` also validates as IPv6.
 */
function normalizeAddress(address: string): string | null {
  const version = isIP(address);
  if (version === 0) return null;
  let unzoned = address;
  if (version === 6 && address.includes('%')) {
    unzoned = address.slice(0, address.indexOf('%'));
    if (isIP(unzoned) !== 6) return null;
  }
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(unzoned);
  const normalized = mapped?.[1] ?? unzoned;
  return isIP(normalized) === 0 ? null : normalized;
}

/**
 * Returns a function that determines the client IP of a request from the socket's remote address
 * and the `X-Forwarded-For` header. The header is only used when the direct peer is a trusted
 * proxy; it is then walked from right to left, skipping trusted proxies, and the first untrusted
 * hop is the client. Returns `null` when no valid address is known.
 */
export function createClientIpResolver(trusted: readonly string[]) {
  const list = new BlockList();
  for (const entry of trusted) {
    const parsed = parseEntry(entry);
    if (parsed === null) throw new Error(`invalid trusted proxy: ${entry}`);
    if (parsed.prefix === undefined) list.addAddress(parsed.address, parsed.family);
    else list.addSubnet(parsed.address, parsed.prefix, parsed.family);
  }
  const isTrusted = (address: string): boolean => {
    const version = isIP(address);
    if (version === 0) return false;
    return list.check(address, version === 4 ? 'ipv4' : 'ipv6');
  };

  return (remoteAddress: string | undefined, forwardedFor: string | undefined): string | null => {
    if (remoteAddress === undefined) return null;
    let client = normalizeAddress(remoteAddress);
    if (client === null) return null;
    if (trusted.length === 0 || !isTrusted(client) || forwardedFor === undefined) return client;
    const hops = forwardedFor
      .split(',')
      .map((hop) => normalizeAddress(hop.trim()))
      .reverse();
    for (const hop of hops) {
      // A malformed entry ends the chain of trust: keep the last proxy-reported address.
      if (hop === null) return client;
      client = hop;
      if (!isTrusted(hop)) return hop;
    }
    return client;
  };
}
