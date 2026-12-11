import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { VapidConfig } from '../config.js';
import type {
  EndpointSyntaxResult,
  EndpointValidationResult,
  OutboundPolicy,
} from '../push/outbound-policy.js';

export interface FakeDeviceKeys {
  readonly privateKey: Buffer;
  readonly p256dh: string;
  readonly auth: string;
}

/** Generates a fresh P-256 Web Push subscription key pair + 16-byte auth secret for tests. */
export function generateFakeDeviceKeys(): FakeDeviceKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  const privateKey =
    priv.length < 32 ? Buffer.concat([Buffer.alloc(32 - priv.length), priv]) : priv;
  return {
    privateKey,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}

/** Generates an ephemeral VAPID config at runtime (never committed). */
export function generateTestVapidConfig(subject = 'mailto:test@example.com'): VapidConfig {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  const paddedPriv =
    priv.length < 32 ? Buffer.concat([Buffer.alloc(32 - priv.length), priv]) : priv;
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: paddedPriv.toString('base64url'),
    subject,
  };
}

/**
 * Decrypts an RFC 8291 (`aes128gcm`) encrypted Web Push message body using the test device's
 * private P-256 key and auth secret, verifying real wire-level encryption interoperability.
 */
export function decryptAes128GcmPayload(cipherText: Buffer, device: FakeDeviceKeys): string {
  if (cipherText.length < 21 + 65 + 17) {
    throw new Error('Encrypted payload is too short for RFC 8291 aes128gcm');
  }
  const salt = cipherText.subarray(0, 16);
  const idLen = cipherText[20]!;
  const asPublic = cipherText.subarray(21, 21 + idLen);
  const record = cipherText.subarray(21 + idLen);

  const uaPublic = Buffer.from(device.p256dh, 'base64url');
  const authSecret = Buffer.from(device.auth, 'base64url');

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(device.privateKey);
  const ecdhSecret = ecdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  );

  const encrypted = record.subarray(0, record.length - 16);
  const authTag = record.subarray(record.length - 16);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(encrypted), decipher.final()]);

  // Strip trailing 0x00 padding and the final 0x02 record delimiter.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) {
    end -= 1;
  }
  if (end < 0 || padded[end] !== 0x02) {
    throw new Error('Missing RFC 8291 record delimiter (0x02)');
  }
  return padded.subarray(0, end).toString('utf8');
}

/**
 * TEST-ONLY outbound policy that permits plain HTTP exclusively to IPv4 loopback (`127.0.0.1`)
 * so integration tests can point WebPushProvider at a local fake push provider HTTP server.
 * Cannot be constructed or enabled via production configuration (`config.ts`).
 */
export function createLoopbackTestOutboundPolicy(): OutboundPolicy {
  function validateEndpointSyntax(endpoint: string): EndpointSyntaxResult {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return { ok: false, reason: 'invalid_url' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, reason: 'invalid_protocol' };
    }
    if (url.hostname !== '127.0.0.1') {
      return { ok: false, reason: 'test_loopback_only' };
    }
    return { ok: true, url };
  }

  function resolveAndValidate(endpoint: string): Promise<EndpointValidationResult> {
    const syntax = validateEndpointSyntax(endpoint);
    if (!syntax.ok) return Promise.resolve(syntax);
    const { url } = syntax;
    const port = url.port !== '' ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    return Promise.resolve({
      ok: true,
      target: {
        url,
        hostname: '127.0.0.1',
        port,
        address: '127.0.0.1',
        family: 4,
      },
    });
  }

  return {
    allowHttp: true,
    validateEndpointSyntax,
    resolveAndValidate,
  };
}

export interface CapturedPushRequest {
  readonly path: string;
  readonly method: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Buffer;
}

export type FakePushHandler = (
  req: CapturedPushRequest,
  res: ServerResponse,
  callIndex: number,
) => void | Promise<void>;

export interface FakePushServer {
  readonly origin: string;
  readonly requests: CapturedPushRequest[];
  endpointFor(deviceKey: string): string;
  setHandler(handler: FakePushHandler): void;
  reset(): void;
  close(): Promise<void>;
}

/** Starts a local HTTP server on `127.0.0.1:0` acting as a programmable fake Web Push provider. */
export async function startFakePushServer(
  initialHandler?: FakePushHandler,
): Promise<FakePushServer> {
  const requests: CapturedPushRequest[] = [];
  let handler: FakePushHandler =
    initialHandler ??
    ((_req, res) => {
      res.writeHead(201);
      res.end();
    });

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const captured: CapturedPushRequest = {
        path: req.url ?? '/',
        method: req.method ?? 'POST',
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(captured);
      const callIndex = requests.length - 1;
      void Promise.resolve(handler(captured, res, callIndex));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${addr.port}`;

  return {
    origin,
    requests,
    endpointFor(deviceKey: string) {
      return `${origin}/push/${deviceKey}`;
    },
    setHandler(next: FakePushHandler) {
      handler = next;
    },
    reset() {
      requests.length = 0;
      handler = (_req, res) => {
        res.writeHead(201);
        res.end();
      };
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
