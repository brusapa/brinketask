import { describe, expect, it } from 'vitest';
import { resolveHealthcheckUrl, runHealthcheck } from './healthcheck.js';

describe('resolveHealthcheckUrl', () => {
  it('defaults to http://127.0.0.1:8080/healthz', () => {
    expect(resolveHealthcheckUrl({})).toBe('http://127.0.0.1:8080/healthz');
  });

  it('maps wildcard bind hosts to loopback and preserves explicit hosts and ports', () => {
    expect(resolveHealthcheckUrl({ HOST: '0.0.0.0', PORT: '9000' })).toBe(
      'http://127.0.0.1:9000/healthz',
    );
    expect(resolveHealthcheckUrl({ HOST: '::', PORT: '8080' })).toBe('http://[::1]:8080/healthz');
    expect(resolveHealthcheckUrl({ HOST: '::1', PORT: '8081' })).toBe('http://[::1]:8081/healthz');
    expect(resolveHealthcheckUrl({ HOST: '127.0.0.1', PORT: '8082' })).toBe(
      'http://127.0.0.1:8082/healthz',
    );
  });

  it('rejects invalid ports', () => {
    expect(() => resolveHealthcheckUrl({ PORT: '0' })).toThrow(/invalid PORT/);
    expect(() => resolveHealthcheckUrl({ PORT: '70000' })).toThrow(/invalid PORT/);
    expect(() => resolveHealthcheckUrl({ PORT: 'abc' })).toThrow(/invalid PORT/);
  });
});

describe('runHealthcheck', () => {
  it('succeeds on HTTP 200 and fails on non-200 or network errors', async () => {
    const ok = await runHealthcheck({
      env: { HOST: '0.0.0.0', PORT: '8080' },
      fetchImpl: (input) => {
        expect(input).toBe('http://127.0.0.1:8080/healthz');
        return Promise.resolve(new Response('{"status":"ok"}', { status: 200 }));
      },
    });
    expect(ok).toEqual({ ok: true, status: 200 });

    const degraded = await runHealthcheck({
      env: {},
      fetchImpl: () => Promise.resolve(new Response('{"status":"error"}', { status: 503 })),
    });
    expect(degraded).toEqual({ ok: false, status: 503 });

    const refused = await runHealthcheck({
      env: {},
      fetchImpl: () => Promise.reject(new Error('connect ECONNREFUSED')),
    });
    expect(refused).toEqual({ ok: false, error: 'connect ECONNREFUSED' });
  });
});
