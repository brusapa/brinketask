const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether a URL may be used to talk to the identity provider: `https:`, or plain `http:` only on
 * the loopback interface (local test setups). Shared by the configuration check of the issuer and
 * by the check of the endpoints the provider advertises in its discovery document.
 */
export function isSecureOrLoopback(url: URL | string): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
}
