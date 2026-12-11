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
  ])('rejects %j (%s) with /', (input, why) => {
    expect(why).not.toBe('');
    expect(sanitizeRedirectTo(input)).toBe('/');
  });
});
