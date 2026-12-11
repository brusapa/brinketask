import { describe, expect, it } from 'vitest';
import { sanitizeRedirectTo } from './redirect.js';

describe('sanitizeRedirectTo', () => {
  it.each([
    ['/', '/'],
    ['/lists/inbox', '/lists/inbox'],
    ['/lists/inbox?view=today#task-1', '/lists/inbox?view=today#task-1'],
    ['/a/../b', '/b'],
    ['/%2F%2Fevil.example', '/%2F%2Fevil.example'],
    ['/search?q=a%20b', '/search?q=a%20b'],
    ['/authors', '/authors'],
  ])('keeps the local path %j as %j', (input, expected) => {
    expect(sanitizeRedirectTo(input)).toBe(expected);
  });

  it.each([
    [undefined, 'missing'],
    [null, 'null'],
    ['', 'empty'],
    ['//evil.example', 'protocol-relative'],
    ['//evil.example/path', 'protocol-relative with path'],
    ['/\\evil.example', 'backslash protocol-relative'],
    ['\\\\evil.example', 'double backslash'],
    ['/path\\..\\x', 'backslash inside the path'],
    ['https://evil.example/', 'absolute https URL'],
    ['http://localhost:8080/', 'absolute URL to the same host'],
    ['javascript:alert(1)', 'javascript URL'],
    ['data:text/html,x', 'data URL'],
    ['evil.example', 'relative without a leading slash'],
    ['./x', 'dot-relative'],
    ['/\tevil', 'tab'],
    ['/\n/evil.example', 'newline'],
    ['/\r\nLocation: x', 'header injection'],
    ['/\u0000x', 'NUL'],
    ['/\u007fx', 'DEL'],
    ['/\u0085x', 'C1 control'],
    ['/ x', 'line separator'],
    ['/ x', 'space'],
    ['/auth/login', 'login loop'],
    ['/auth/callback?code=x', 'callback'],
    ['/auth', 'auth root'],
    [`/${'a'.repeat(2048)}`, 'overlong'],
    ['/a/..//evil.example', 'dot segments to protocol-relative'],
    ['/.//evil.example', 'single dot to protocol-relative'],
    ['/..//evil.example', 'leading dot-dot to protocol-relative'],
    ['/%2e%2e//evil.example', 'encoded dot-dot'],
    ['/%2E%2E//evil.example', 'encoded dot-dot (upper case)'],
    ['/%2e//evil.example', 'encoded dot'],
    ['/.%2e//evil.example', 'mixed dot-dot'],
    ['/a/b/../..//evil.example', 'nested dot segments'],
    ['/a/%2e%2e//evil.example/x?y#z', 'encoded dot-dot with query and fragment'],
    ['/a/../auth/login', 'dot segments into /auth'],
    ['/%2e%2e/auth/callback', 'encoded dot-dot into /auth'],
  ])('rejects %j (%s) with /', (input, why) => {
    expect(why).not.toBe('');
    expect(sanitizeRedirectTo(input)).toBe('/');
  });

  it('only returns values that keep the origin and do not change when parsed again', () => {
    const base = 'https://app.example';
    const inputs = [
      '/lists/inbox?x=1#y',
      '/a/../b',
      '/a/..//evil.example',
      '/.//evil.example',
      '/%2e%2e//evil.example',
      '/%2e%2e/%2e%2e//evil.example',
      '/a/./b/../../..//evil.example',
    ];
    for (const input of inputs) {
      const output = sanitizeRedirectTo(input);
      const parsed = new URL(output, base);
      expect(parsed.origin).toBe(base);
      expect(`${parsed.pathname}${parsed.search}${parsed.hash}`).toBe(output);
      expect(sanitizeRedirectTo(output)).toBe(output);
    }
  });
});
