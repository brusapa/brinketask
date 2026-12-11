const DEFAULT_REDIRECT = '/';
const MAX_LENGTH = 2048;
const BASE = 'http://brinketask.invalid';

/**
 * Sanitizes the `redirect_to` parameter of `/auth/login`: only relative local paths are accepted
 * (`/lists/inbox?x=1#y`). Anything else — absolute or protocol-relative URLs (`//evil`, `/\evil`),
 * backslashes, control characters, paths under `/auth/` (which would loop), overlong values, or
 * paths whose dot segments normalize to one of those (`/a/..//evil`) — yields `/`.
 */
export function sanitizeRedirectTo(value: string | undefined | null): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LENGTH) {
    return DEFAULT_REDIRECT;
  }
  if (!value.startsWith('/') || value.startsWith('//')) return DEFAULT_REDIRECT;
  // Browsers treat "\" like "/" in URLs ("/\evil.com" is protocol-relative).
  if (value.includes('\\')) return DEFAULT_REDIRECT;
  // Control characters (including tab and newlines, which URL parsers strip) and whitespace.
  if (hasForbiddenCharacter(value)) return DEFAULT_REDIRECT;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return DEFAULT_REDIRECT;
  }
  if (url.origin !== BASE) return DEFAULT_REDIRECT;
  // Dot segments are resolved by the parser: "/a/..//evil", "/.//evil" or "/%2e%2e//evil" all
  // normalize to "//evil", which a browser reads as another host. Check the normalized result.
  if (!url.pathname.startsWith('/') || url.pathname.startsWith('//')) return DEFAULT_REDIRECT;
  if (url.pathname.includes('\\')) return DEFAULT_REDIRECT;
  if (url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return DEFAULT_REDIRECT;
  const normalized = `${url.pathname}${url.search}${url.hash}`;
  if (!isIdempotent(normalized)) return DEFAULT_REDIRECT;
  return normalized;
}

/** The value re-parses to itself on the same origin (no further normalization can happen). */
function isIdempotent(value: string): boolean {
  try {
    const again = new URL(value, BASE);
    return again.origin === BASE && `${again.pathname}${again.search}${again.hash}` === value;
  } catch {
    return false;
  }
}

/** C0/C1 control characters, space, and the Unicode line/paragraph separators. */
function hasForbiddenCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}
