import { createECDH, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeRegionTimeZone } from '@brinketask/core';
import { z } from 'zod';
import secretVariables from './secret-variables.json' with { type: 'json' };
import { parseTrustedProxies } from './http/client-ip.js';
import { isSecureOrLoopback } from './http/secure-url.js';

/**
 * Environment variables that hold secrets. Each one may instead be provided through a
 * `<NAME>_FILE` variable pointing to a file with the value (Docker/Podman secrets,
 * systemd credentials, sops/agenix...). The list lives in `secret-variables.json` because the
 * NixOS module reads it too: none of these may be set through `services.brinketask.settings`.
 */
export const SECRET_VARIABLES: readonly string[] = secretVariables;

const booleanFlag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'], {
      error: 'must be one of true, false, 1, 0, yes, no',
    })
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true' || value === '1' || value === 'yes');

const envSchema = z.object({
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  DATABASE_URL: z
    .string({ error: 'is required' })
    .min(1, { error: 'is required' })
    .refine((value) => /^postgres(ql)?:\/\//.test(value), {
      error: 'must be a postgres:// or postgresql:// URL',
    }),
  BRINKETASK_PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  BRINKETASK_MIGRATE: booleanFlag(true),
  BRINKETASK_STATIC_DIR: z.string().min(1).optional(),
  BRINKETASK_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  BRINKETASK_OIDC_ISSUER: z.url({ protocol: /^https?$/ }).optional(),
  BRINKETASK_OIDC_CLIENT_ID: z.string().min(1).optional(),
  BRINKETASK_OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  BRINKETASK_OIDC_REDIRECT_URI: z.url({ protocol: /^https?$/ }).optional(),
  BRINKETASK_OIDC_ALLOWED_GROUP: z.string().min(1).default('brinketask'),
  BRINKETASK_DEFAULT_TIME_ZONE: z
    .string()
    .default('Europe/Madrid')
    .transform((value, ctx) => {
      const zone = normalizeRegionTimeZone(value);
      if (zone === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be an IANA time zone of a region (e.g. Europe/Madrid), not a fixed offset',
        });
        return z.NEVER;
      }
      return zone;
    }),
  BRINKETASK_TRUST_PROXY: z
    .string()
    .default('')
    .transform((value, ctx) => {
      const result = parseTrustedProxies(value);
      if ('error' in result) {
        ctx.addIssue({ code: 'custom', message: result.error });
        return z.NEVER;
      }
      return result.entries;
    }),
  BRINKETASK_SCHEDULER: booleanFlag(true),
  BRINKETASK_PURGE_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(86_400).default(900),
  BRINKETASK_VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  BRINKETASK_VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  BRINKETASK_VAPID_SUBJECT: z.string().min(1).optional(),
});

/** Settings of the OpenID Connect relying party (see docs/deployment.md). */
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowedGroup: string;
}

/** VAPID settings for Web Push delivery (see docs/deployment.md). */
export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  publicUrl: string | undefined;
  migrate: boolean;
  staticDir: string;
  logLevel: z.infer<typeof envSchema>['BRINKETASK_LOG_LEVEL'];
  /** OIDC login settings; `undefined` when `BRINKETASK_OIDC_ISSUER` is not set (nobody can log in). */
  oidc: OidcConfig | undefined;
  /** Time zone given to new users on their first login. */
  defaultTimeZone: string;
  /** IPs/CIDRs of reverse proxies whose `X-Forwarded-For` header is trusted. */
  trustProxy: string[];
  /** Whether the in-process reminder scheduler loop is enabled (default true). */
  scheduler: boolean;
  /** Interval in milliseconds for the periodic maintenance purge loop (default 15 minutes). */
  purgeIntervalMs: number;
  /** VAPID settings for Web Push; `undefined` when none of the VAPID variables are set. */
  vapid: VapidConfig | undefined;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

// Paths are resolved relative to this module, which lives one level below the server package
// root both in the source tree (src/config.ts) and in the bundle (dist/main.js).
const packageRoot = resolve(import.meta.dirname, '..');

/** Default location of the built SPA when running from the source tree. */
const defaultStaticDir = resolve(packageRoot, '../web/dist');

/** Folder with the SQL migrations generated by drizzle-kit. */
export const migrationsFolder = resolve(packageRoot, 'drizzle');

type Env = Record<string, string | undefined>;

function resolveSecretFiles(env: Env, issues: string[]): Env {
  const resolved: Env = { ...env };
  for (const name of SECRET_VARIABLES) {
    const fileVariable = `${name}_FILE`;
    const file = env[fileVariable];
    if (file === undefined || file === '') continue;
    if (env[name] !== undefined && env[name] !== '') {
      issues.push(`${name} and ${fileVariable} are both set; set only one of them`);
      continue;
    }
    try {
      resolved[name] = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
    } catch (error) {
      issues.push(`${fileVariable}: cannot read ${file} (${(error as Error).message})`);
    }
  }
  return resolved;
}

/** Parses and validates the configuration. Throws a {@link ConfigError} listing every problem. */
export function loadConfig(env: Env = process.env): Config {
  const issues: string[] = [];
  const resolvedEnv = resolveSecretFiles(env, issues);
  // Treat empty variables as unset so that `FOO=` falls back to the default.
  const nonEmpty = Object.fromEntries(
    Object.entries(resolvedEnv).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = envSchema.safeParse(nonEmpty);
  if (!result.success) {
    for (const issue of result.error.issues) {
      issues.push(`${issue.path.join('.')}: ${issue.message}`);
    }
  }
  if (issues.length > 0 || !result.success) throw new ConfigError(issues);

  const data = result.data;
  const publicUrl = data.BRINKETASK_PUBLIC_URL?.replace(/\/+$/, '');
  const oidc = oidcConfig(data, publicUrl, issues);
  const vapid = vapidConfig(data, issues);
  if (issues.length > 0) throw new ConfigError(issues);
  return {
    host: data.HOST,
    port: data.PORT,
    databaseUrl: data.DATABASE_URL,
    publicUrl,
    migrate: data.BRINKETASK_MIGRATE,
    staticDir: resolve(data.BRINKETASK_STATIC_DIR ?? defaultStaticDir),
    logLevel: data.BRINKETASK_LOG_LEVEL,
    oidc,
    defaultTimeZone: data.BRINKETASK_DEFAULT_TIME_ZONE,
    trustProxy: data.BRINKETASK_TRUST_PROXY,
    scheduler: data.BRINKETASK_SCHEDULER,
    purgeIntervalMs: data.BRINKETASK_PURGE_INTERVAL_SECONDS * 1000,
    vapid,
  };
}

const BASE64URL_NO_PADDING = /^[A-Za-z0-9_-]+$/;

function decodeBase64UrlExact(value: string, expectedBytes: number): Buffer | null {
  if (!BASE64URL_NO_PADDING.test(value)) return null;
  const buf = Buffer.from(value, 'base64url');
  if (buf.length !== expectedBytes) return null;
  // Reject non-canonical trailing bits in base64url encoding.
  if (buf.toString('base64url') !== value) return null;
  return buf;
}

function isValidVapidSubject(subject: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(subject);
  } catch {
    return false;
  }
  if (parsed.protocol === 'mailto:') {
    return parsed.pathname.includes('@') && parsed.pathname.length >= 3;
  }
  if (parsed.protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  return false;
}

function vapidConfig(data: z.infer<typeof envSchema>, issues: string[]): VapidConfig | undefined {
  const publicKey = data.BRINKETASK_VAPID_PUBLIC_KEY;
  const privateKey = data.BRINKETASK_VAPID_PRIVATE_KEY;
  const subject = data.BRINKETASK_VAPID_SUBJECT;
  if (publicKey === undefined && privateKey === undefined && subject === undefined) {
    return undefined;
  }
  const before = issues.length;
  if (publicKey === undefined) {
    issues.push(
      'BRINKETASK_VAPID_PUBLIC_KEY: is required (set both BRINKETASK_VAPID_PUBLIC_KEY and BRINKETASK_VAPID_PRIVATE_KEY, plus BRINKETASK_VAPID_SUBJECT)',
    );
  }
  if (privateKey === undefined) {
    issues.push(
      'BRINKETASK_VAPID_PRIVATE_KEY: is required (or BRINKETASK_VAPID_PRIVATE_KEY_FILE; set both BRINKETASK_VAPID_PUBLIC_KEY and BRINKETASK_VAPID_PRIVATE_KEY, plus BRINKETASK_VAPID_SUBJECT)',
    );
  }
  if (subject === undefined) {
    issues.push('BRINKETASK_VAPID_SUBJECT: is required (must be a mailto: or https:// URI)');
  }

  let pubBuf: Buffer | null = null;
  let privBuf: Buffer | null = null;
  if (publicKey !== undefined) {
    pubBuf = decodeBase64UrlExact(publicKey, 65);
    if (pubBuf === null || pubBuf[0] !== 0x04) {
      issues.push(
        'BRINKETASK_VAPID_PUBLIC_KEY: must be an unpadded base64url-encoded 65-byte uncompressed P-256 public key',
      );
      pubBuf = null;
    }
  }
  if (privateKey !== undefined) {
    privBuf = decodeBase64UrlExact(privateKey, 32);
    if (privBuf === null) {
      issues.push(
        'BRINKETASK_VAPID_PRIVATE_KEY: must be an unpadded base64url-encoded 32-byte P-256 private key',
      );
    }
  }
  if (subject !== undefined && !isValidVapidSubject(subject)) {
    issues.push('BRINKETASK_VAPID_SUBJECT: must be a valid mailto: or https:// URI');
  }

  if (pubBuf !== null && privBuf !== null) {
    try {
      const ecdh = createECDH('prime256v1');
      ecdh.setPrivateKey(privBuf);
      const derivedPublic = ecdh.getPublicKey();
      if (derivedPublic.length !== pubBuf.length || !timingSafeEqual(derivedPublic, pubBuf)) {
        issues.push(
          'BRINKETASK_VAPID_PUBLIC_KEY: does not match BRINKETASK_VAPID_PRIVATE_KEY (key pair mismatch)',
        );
      }
    } catch {
      issues.push('BRINKETASK_VAPID_PRIVATE_KEY: is not a valid P-256 scalar');
    }
  }

  if (
    issues.length > before ||
    publicKey === undefined ||
    privateKey === undefined ||
    subject === undefined
  ) {
    return undefined;
  }
  return { publicKey, privateKey, subject };
}

function oidcConfig(
  data: z.infer<typeof envSchema>,
  publicUrl: string | undefined,
  issues: string[],
): OidcConfig | undefined {
  const issuer = data.BRINKETASK_OIDC_ISSUER;
  const clientId = data.BRINKETASK_OIDC_CLIENT_ID;
  const clientSecret = data.BRINKETASK_OIDC_CLIENT_SECRET;
  if (issuer === undefined) {
    if (clientId !== undefined || clientSecret !== undefined) {
      issues.push('BRINKETASK_OIDC_ISSUER: is required when the other OIDC variables are set');
    }
    return undefined;
  }
  const before = issues.length;
  if (clientId === undefined) issues.push('BRINKETASK_OIDC_CLIENT_ID: is required');
  if (clientSecret === undefined) {
    issues.push(
      'BRINKETASK_OIDC_CLIENT_SECRET: is required (or BRINKETASK_OIDC_CLIENT_SECRET_FILE)',
    );
  }
  if (publicUrl === undefined) {
    issues.push('BRINKETASK_PUBLIC_URL: is required when BRINKETASK_OIDC_ISSUER is set');
  }
  if (!isSecureOrLoopback(new URL(issuer))) {
    issues.push('BRINKETASK_OIDC_ISSUER: must be an https:// URL (http:// only on localhost)');
  }
  const redirectUri =
    data.BRINKETASK_OIDC_REDIRECT_URI ??
    (publicUrl === undefined ? undefined : `${publicUrl}/auth/callback`);
  if (
    redirectUri !== undefined &&
    publicUrl !== undefined &&
    new URL(redirectUri).origin !== new URL(publicUrl).origin
  ) {
    // The browser-binding cookie set by /auth/login is only sent back to the same origin.
    issues.push('BRINKETASK_OIDC_REDIRECT_URI: must be on the origin of BRINKETASK_PUBLIC_URL');
  }
  if (
    issues.length > before ||
    clientId === undefined ||
    clientSecret === undefined ||
    redirectUri === undefined
  ) {
    return undefined;
  }
  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
    allowedGroup: data.BRINKETASK_OIDC_ALLOWED_GROUP,
  };
}
