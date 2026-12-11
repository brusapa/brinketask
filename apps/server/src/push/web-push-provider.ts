import http from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import webPush from 'web-push';
import type { VapidConfig } from '../config.js';
import {
  createDefaultOutboundPolicy,
  type EndpointValidationResult,
  type OutboundPolicy,
  type ValidatedEndpoint,
} from './outbound-policy.js';
import type {
  PushProvider,
  PushSendOptions,
  PushSendResult,
  PushSubscriptionTarget,
} from './provider.js';

/** Maximum UTF-8 byte length of plaintext push payload before RFC 8291 encryption. */
export const MAX_PUSH_PAYLOAD_BYTES = 3800;
/** Maximum RFC 8291 encrypted payload byte length (RFC 8030 / Web Push standard limit is 4096). */
export const MAX_ENCRYPTED_PUSH_BYTES = 4096;
/** Default TCP + TLS connect timeout in milliseconds. */
export const DEFAULT_PUSH_CONNECT_TIMEOUT_MS = 5_000;
/** Default total request timeout in milliseconds. */
export const DEFAULT_PUSH_TOTAL_TIMEOUT_MS = 10_000;
/** Default Web Push message TTL (1 hour, matching the late-delivery discard window). */
export const DEFAULT_PUSH_TTL_SECONDS = 3_600;
const MAX_RETRY_AFTER_SECONDS = 900;
const MAX_RESPONSE_BODY_BYTES = 1024;

export interface WebPushProviderOptions {
  readonly vapid: VapidConfig;
  /** Outbound SSRF policy. Defaults to the strict production HTTPS + public-IP policy. */
  readonly outboundPolicy?: OutboundPolicy | undefined;
  readonly connectTimeoutMs?: number | undefined;
  readonly totalTimeoutMs?: number | undefined;
}

function parseRetryAfterSeconds(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  if (/^\d+$/.test(raw.trim())) {
    const secs = Number(raw.trim());
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(secs, MAX_RETRY_AFTER_SECONDS);
    }
  }
  return undefined;
}

/**
 * Custom DNS lookup callback that unconditionally returns the pre-validated IP address
 * without performing any DNS re-resolution between policy validation and TCP connect.
 */
function pinnedLookup(target: ValidatedEndpoint) {
  return (
    _hostname: string,
    options: { all?: boolean | undefined },
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    if (options.all) {
      callback(null, [{ address: target.address, family: target.family }]);
    } else {
      callback(null, target.address, target.family);
    }
  };
}

function classifyStatusCode(
  statusCode: number,
  retryAfterHeader: string | string[] | undefined,
): PushSendResult {
  if (statusCode >= 200 && statusCode < 300) {
    return { outcome: 'accepted', statusCode };
  }
  if (statusCode === 404 || statusCode === 410) {
    return { outcome: 'gone', statusCode, error: `http_${statusCode}` };
  }
  if (statusCode === 429 || (statusCode >= 500 && statusCode < 600)) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);
    return {
      outcome: 'retryable',
      statusCode,
      error: `http_${statusCode}`,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }
  if (statusCode >= 300 && statusCode < 400) {
    return { outcome: 'failed', statusCode, error: 'redirect_refused' };
  }
  return { outcome: 'failed', statusCode, error: `http_${statusCode}` };
}

function sendPinnedRequest(
  target: ValidatedEndpoint,
  headers: Record<string, string | number>,
  body: Buffer,
  options: {
    readonly allowHttp: boolean;
    readonly connectTimeoutMs: number;
    readonly totalTimeoutMs: number;
  },
): Promise<PushSendResult> {
  const isHttp = target.url.protocol === 'http:';
  if (isHttp && !options.allowHttp) {
    return Promise.resolve({ outcome: 'failed', statusCode: null, error: 'https_required' });
  }

  return new Promise<PushSendResult>((resolve) => {
    let settled = false;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: PushSendResult) => {
      if (settled) return;
      settled = true;
      if (connectTimer) clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      resolve(result);
    };

    const pathWithQuery = `${target.url.pathname}${target.url.search}`;
    const commonOptions = {
      hostname: target.hostname,
      port: target.port,
      path: pathWithQuery,
      method: 'POST',
      headers,
      lookup: pinnedLookup(target),
      // Never reuse pooled sockets across endpoints; prevents stale socket/host confusion.
      agent: false,
    };

    const req = isHttp
      ? http.request(commonOptions)
      : https.request({
          ...commonOptions,
          // Preserve SNI + TLS hostname verification against the original hostname when not an IP literal.
          ...(isIP(target.hostname) === 0 ? { servername: target.hostname } : {}),
        });

    const totalTimer = setTimeout(() => {
      req.destroy(new Error('total_timeout'));
      finish({ outcome: 'retryable', statusCode: null, error: 'timeout' });
    }, options.totalTimeoutMs);
    totalTimer.unref();

    connectTimer = setTimeout(() => {
      req.destroy(new Error('connect_timeout'));
      finish({ outcome: 'retryable', statusCode: null, error: 'connect_timeout' });
    }, options.connectTimeoutMs);
    connectTimer.unref();

    req.on('socket', (socket) => {
      const clearConnectTimer = () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
      };
      if (isHttp) {
        socket.once('connect', clearConnectTimer);
      } else {
        socket.once('secureConnect', clearConnectTimer);
      }
    });

    req.on('response', (res) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = undefined;
      }
      let readBytes = 0;
      res.on('data', (chunk: Buffer) => {
        readBytes += chunk.length;
        if (readBytes > MAX_RESPONSE_BODY_BYTES) {
          res.destroy();
        }
      });
      res.on('end', () => {
        const statusCode = res.statusCode ?? 0;
        finish(classifyStatusCode(statusCode, res.headers['retry-after']));
      });
      res.on('close', () => {
        const statusCode = res.statusCode ?? 0;
        if (statusCode > 0) {
          finish(classifyStatusCode(statusCode, res.headers['retry-after']));
        } else {
          finish({ outcome: 'retryable', statusCode: null, error: 'connection_closed' });
        }
      });
      res.on('error', () => {
        finish({ outcome: 'retryable', statusCode: null, error: 'response_error' });
      });
    });

    req.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? err.message;
      // Never return full endpoint URL or raw network details containing sensitive paths.
      const sanitized =
        code === 'connect_timeout' || code === 'total_timeout'
          ? code
          : typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code)
            ? `network_${err.code.toLowerCase()}`
            : 'network_error';
      finish({ outcome: 'retryable', statusCode: null, error: sanitized });
    });

    req.end(body);
  });
}

/**
 * Web Push provider using `web-push` for RFC 8291 (`aes128gcm`) encryption and RFC 8292 VAPID
 * signing, combined with a pinned-IP HTTPS transport that enforces the outbound SSRF policy
 * (no re-resolution, no redirects, bounded payload size, short connect and total timeouts).
 */
export class WebPushProvider implements PushProvider {
  readonly platform = 'webpush' as const;
  private readonly vapid: VapidConfig;
  private readonly outboundPolicy: OutboundPolicy;
  private readonly connectTimeoutMs: number;
  private readonly totalTimeoutMs: number;

  constructor(options: WebPushProviderOptions) {
    this.vapid = options.vapid;
    this.outboundPolicy = options.outboundPolicy ?? createDefaultOutboundPolicy();
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_PUSH_CONNECT_TIMEOUT_MS;
    this.totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_PUSH_TOTAL_TIMEOUT_MS;
  }

  get policy(): OutboundPolicy {
    return this.outboundPolicy;
  }

  async send(
    subscription: PushSubscriptionTarget,
    payload: string,
    options?: PushSendOptions,
  ): Promise<PushSendResult> {
    const plaintextBytes = Buffer.byteLength(payload, 'utf8');
    if (plaintextBytes > MAX_PUSH_PAYLOAD_BYTES) {
      return { outcome: 'failed', statusCode: null, error: 'payload_too_large' };
    }

    const deadlineMs = Date.now() + this.totalTimeoutMs;

    const resolvePromise = this.outboundPolicy.resolveAndValidate(subscription.endpoint);
    // Suppress late unhandled rejections if the deadline wins the race before lookup settles.
    resolvePromise.catch(() => undefined);

    const dnsTimedOut = Symbol('dnsTimedOut');
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    let validation: EndpointValidationResult | typeof dnsTimedOut;
    try {
      validation = await Promise.race([
        resolvePromise,
        new Promise<typeof dnsTimedOut>((resolve) => {
          dnsTimer = setTimeout(() => resolve(dnsTimedOut), this.totalTimeoutMs);
          dnsTimer.unref();
        }),
      ]);
    } finally {
      if (dnsTimer !== undefined) clearTimeout(dnsTimer);
    }

    if (validation === dnsTimedOut) {
      return { outcome: 'retryable', statusCode: null, error: 'timeout' };
    }
    if (!validation.ok) {
      // Transient DNS resolution failures are retryable; policy/URL rejections are permanent.
      if (validation.reason === 'dns_resolution_failed') {
        return { outcome: 'retryable', statusCode: null, error: validation.reason };
      }
      return { outcome: 'failed', statusCode: null, error: `policy_${validation.reason}` };
    }

    const { target } = validation;
    let cipherText: Buffer;
    let vapidHeaders: Record<string, string>;
    try {
      const encrypted = webPush.encrypt(
        subscription.p256dh,
        subscription.auth,
        payload,
        'aes128gcm',
      );
      cipherText = encrypted.cipherText;
      if (cipherText.length > MAX_ENCRYPTED_PUSH_BYTES) {
        return { outcome: 'failed', statusCode: null, error: 'payload_too_large' };
      }
      vapidHeaders = webPush.getVapidHeaders(
        target.url.origin,
        this.vapid.subject,
        this.vapid.publicKey,
        this.vapid.privateKey,
        'aes128gcm',
      );
    } catch {
      return { outcome: 'failed', statusCode: null, error: 'encryption_or_vapid_failed' };
    }

    const remainingTotalMs = deadlineMs - Date.now();
    if (remainingTotalMs <= 0) {
      return { outcome: 'retryable', statusCode: null, error: 'timeout' };
    }

    const ttlSeconds = options?.ttlSeconds ?? DEFAULT_PUSH_TTL_SECONDS;
    const headers: Record<string, string | number> = {
      TTL: String(ttlSeconds),
      Urgency: options?.urgency ?? 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Content-Length': cipherText.length,
      ...vapidHeaders,
      ...(options?.topic ? { Topic: options.topic } : {}),
    };

    return sendPinnedRequest(target, headers, cipherText, {
      allowHttp: this.outboundPolicy.allowHttp,
      connectTimeoutMs: Math.min(this.connectTimeoutMs, remainingTotalMs),
      totalTimeoutMs: remainingTotalMs,
    });
  }
}
