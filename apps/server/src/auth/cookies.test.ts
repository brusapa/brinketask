import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  clearLoginBindingCookie,
  clearSessionCookie,
  LOGIN_BINDING_COOKIE,
  SESSION_COOKIE,
  setLoginBindingCookie,
  setSessionCookie,
} from './cookies.js';

async function setCookieHeader(handler: (c: Parameters<typeof setSessionCookie>[0]) => void) {
  const app = new Hono();
  app.get('/', (c) => {
    handler(c);
    return c.body(null, 204);
  });
  const response = await app.request('/');
  return response.headers.getSetCookie();
}

/** Splits a Set-Cookie header into its name=value and a map of lower-cased attributes. */
function parse(header: string) {
  const [pair = '', ...attributes] = header.split(';').map((part) => part.trim());
  return {
    pair,
    attributes: new Map(
      attributes.map((attribute) => {
        const [name = '', value = ''] = attribute.split('=');
        return [name.toLowerCase(), value];
      }),
    ),
  };
}

describe('cookies', () => {
  it('uses __Host- names', () => {
    expect(SESSION_COOKIE).toMatch(/^__Host-/);
    expect(LOGIN_BINDING_COOKIE).toMatch(/^__Host-/);
  });

  it('sets the session cookie with HttpOnly, Secure, SameSite=Lax, Path=/ and no Domain', async () => {
    const [header] = await setCookieHeader((c) => setSessionCookie(c, 'token', 30 * 86400));
    const { pair, attributes } = parse(header ?? '');
    expect(pair).toBe(`${SESSION_COOKIE}=token`);
    expect(attributes.has('httponly')).toBe(true);
    expect(attributes.has('secure')).toBe(true);
    expect(attributes.get('samesite')).toBe('Lax');
    expect(attributes.get('path')).toBe('/');
    expect(attributes.get('max-age')).toBe(String(30 * 86400));
    expect(attributes.has('domain')).toBe(false);
  });

  it('sets the login binding cookie for 10 minutes with the same attributes', async () => {
    const [header] = await setCookieHeader((c) => setLoginBindingCookie(c, 'binding'));
    const { pair, attributes } = parse(header ?? '');
    expect(pair).toBe(`${LOGIN_BINDING_COOKIE}=binding`);
    expect(attributes.has('httponly')).toBe(true);
    expect(attributes.has('secure')).toBe(true);
    expect(attributes.get('samesite')).toBe('Lax');
    expect(attributes.get('path')).toBe('/');
    expect(attributes.get('max-age')).toBe('600');
    expect(attributes.has('domain')).toBe(false);
  });

  it('clears cookies with matching attributes', async () => {
    const headers = await setCookieHeader((c) => {
      clearSessionCookie(c);
      clearLoginBindingCookie(c);
    });
    expect(headers).toHaveLength(2);
    for (const header of headers) {
      const { pair, attributes } = parse(header);
      expect(pair).toMatch(/^__Host-[a-z-]+=$/);
      expect(attributes.get('max-age')).toBe('0');
      expect(attributes.has('secure')).toBe(true);
      expect(attributes.get('path')).toBe('/');
    }
  });
});
