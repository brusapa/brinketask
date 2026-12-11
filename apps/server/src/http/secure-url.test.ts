import { describe, expect, it } from 'vitest';
import { isSecureOrLoopback } from './secure-url.js';

describe('isSecureOrLoopback', () => {
  it.each([
    'https://id.example',
    'https://id.example:8443/token',
    'http://localhost:1411',
    'http://127.0.0.1:1411/token',
    'http://[::1]:1411/jwks',
  ])('accepts %s', (url) => {
    expect(isSecureOrLoopback(url)).toBe(true);
    expect(isSecureOrLoopback(new URL(url))).toBe(true);
  });

  it.each([
    'http://id.example',
    'http://192.0.2.1/token',
    'http://localhost.evil.example/',
    'http://[2001:db8::1]/',
    'ftp://localhost/',
    'not a url',
    '',
  ])('rejects %s', (url) => {
    expect(isSecureOrLoopback(url)).toBe(false);
  });
});
