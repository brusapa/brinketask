import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createLoopbackTestOutboundPolicy,
  decryptAes128GcmPayload,
  generateFakeDeviceKeys,
  generateTestVapidConfig,
  startFakePushServer,
  type FakePushServer,
} from '../test/fake-push-provider.js';
import { MAX_PUSH_PAYLOAD_BYTES, WebPushProvider } from './web-push-provider.js';

describe('WebPushProvider', () => {
  const vapid = generateTestVapidConfig();
  let server: FakePushServer;
  let provider: WebPushProvider;

  beforeAll(async () => {
    server = await startFakePushServer();
    provider = new WebPushProvider({
      vapid,
      outboundPolicy: createLoopbackTestOutboundPolicy(),
      connectTimeoutMs: 2_000,
      totalTimeoutMs: 2_000,
    });
  });

  beforeEach(() => {
    server.reset();
  });

  afterAll(async () => {
    await server.close();
  });

  it('encrypts payload (RFC 8291 aes128gcm) and signs VAPID Authorization header', async () => {
    const device = generateFakeDeviceKeys();
    const plaintext = JSON.stringify({
      title: 'Pay rent',
      body: 'Task reminder',
      tag: 'reminder:01950000-0000-7000-8000-000000000001',
      token: 'secret-action-token',
    });

    const result = await provider.send(
      {
        id: '01950000-0000-7000-8000-000000000010',
        platform: 'webpush',
        endpoint: server.endpointFor('dev-1'),
        p256dh: device.p256dh,
        auth: device.auth,
      },
      plaintext,
    );

    expect(result).toEqual({ outcome: 'accepted', statusCode: 201 });
    expect(server.requests).toHaveLength(1);
    const req = server.requests[0]!;
    expect(req.path).toBe('/push/dev-1');
    expect(req.headers['content-encoding']).toBe('aes128gcm');
    expect(req.headers.authorization).toMatch(/^vapid t=[^,]+,\s*k=/);
    expect(req.body.includes('secret-action-token')).toBe(false);

    const decrypted = decryptAes128GcmPayload(req.body, device);
    expect(decrypted).toBe(plaintext);
  });

  it('refuses 3xx redirects without following them', async () => {
    const device = generateFakeDeviceKeys();
    server.setHandler((req, res) => {
      if (req.path === '/push/redirect') {
        res.writeHead(302, { Location: server.endpointFor('target') });
        res.end();
        return;
      }
      res.writeHead(201);
      res.end();
    });

    const result = await provider.send(
      {
        id: '01950000-0000-7000-8000-000000000011',
        platform: 'webpush',
        endpoint: server.endpointFor('redirect'),
        p256dh: device.p256dh,
        auth: device.auth,
      },
      '{"hello":"world"}',
    );

    expect(result).toEqual({ outcome: 'failed', statusCode: 302, error: 'redirect_refused' });
    // Exactly 1 request: the redirect target was never contacted.
    expect(server.requests).toHaveLength(1);
  });

  it('classifies 404/410 as gone, 429/5xx as retryable, and other 4xx as failed', async () => {
    const device = generateFakeDeviceKeys();
    const cases: readonly (readonly [number, string, number | undefined])[] = [
      [404, 'gone', undefined],
      [410, 'gone', undefined],
      [429, 'retryable', 45],
      [500, 'retryable', undefined],
      [503, 'retryable', undefined],
      [400, 'failed', undefined],
      [403, 'failed', undefined],
    ];

    for (const [status, expectedOutcome, retryAfter] of cases) {
      server.setHandler((_req, res) => {
        res.writeHead(
          status,
          retryAfter !== undefined ? { 'Retry-After': String(retryAfter) } : {},
        );
        res.end();
      });
      const result = await provider.send(
        {
          id: '01950000-0000-7000-8000-000000000012',
          platform: 'webpush',
          endpoint: server.endpointFor(`status-${status}`),
          p256dh: device.p256dh,
          auth: device.auth,
        },
        '{}',
      );
      expect(result.outcome).toBe(expectedOutcome);
      expect(result.statusCode).toBe(status);
      if (retryAfter !== undefined) {
        expect(result.retryAfterSeconds).toBe(retryAfter);
      }
    }
  });

  it('enforces payload size cap and production outbound policy', async () => {
    const device = generateFakeDeviceKeys();
    const oversized = 'x'.repeat(MAX_PUSH_PAYLOAD_BYTES + 1);
    const sizeResult = await provider.send(
      {
        id: '01950000-0000-7000-8000-000000000013',
        platform: 'webpush',
        endpoint: server.endpointFor('big'),
        p256dh: device.p256dh,
        auth: device.auth,
      },
      oversized,
    );
    expect(sizeResult).toEqual({ outcome: 'failed', statusCode: null, error: 'payload_too_large' });
    expect(server.requests).toHaveLength(0);

    const strictProvider = new WebPushProvider({ vapid });
    const httpRejected = await strictProvider.send(
      {
        id: '01950000-0000-7000-8000-000000000014',
        platform: 'webpush',
        endpoint: server.endpointFor('blocked'),
        p256dh: device.p256dh,
        auth: device.auth,
      },
      '{}',
    );
    expect(httpRejected).toEqual({
      outcome: 'failed',
      statusCode: null,
      error: 'policy_https_required',
    });
    expect(server.requests).toHaveLength(0);
  });

  it('returns retryable timeout when provider stalls', async () => {
    const device = generateFakeDeviceKeys();
    const fastTimeoutProvider = new WebPushProvider({
      vapid,
      outboundPolicy: createLoopbackTestOutboundPolicy(),
      connectTimeoutMs: 150,
      totalTimeoutMs: 150,
    });
    server.setHandler(() => {
      // Intentionally hang without responding.
    });
    const result = await fastTimeoutProvider.send(
      {
        id: '01950000-0000-7000-8000-000000000015',
        platform: 'webpush',
        endpoint: server.endpointFor('stall'),
        p256dh: device.p256dh,
        auth: device.auth,
      },
      '{}',
    );
    expect(result.outcome).toBe('retryable');
    expect(result.statusCode).toBeNull();
  });
});
