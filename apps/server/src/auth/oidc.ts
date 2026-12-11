import * as client from 'openid-client';
import type { OidcConfig } from '../config.js';
import { isSecureOrLoopback } from '../http/secure-url.js';
import type { Logger } from '../logger.js';

/** Scopes requested at login (SPEC-MVP.md §4). */
export const OIDC_SCOPES = 'openid profile email groups';

/** Timeout, in seconds, of every request to the identity provider. */
const REQUEST_TIMEOUT_SECONDS = 10;

export type OidcConfiguration = client.Configuration;

/** Endpoints of the discovery document the relying party talks to (or sends the browser to). */
const CHECKED_ENDPOINTS = [
  'authorization_endpoint',
  'token_endpoint',
  'userinfo_endpoint',
  'jwks_uri',
] as const;

/** The provider configuration is unsafe to use; login stays unavailable. */
export class InsecureOidcConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsecureOidcConfigurationError';
  }
}

/**
 * Refuses a discovery document that advertises a plain-HTTP endpoint outside the loopback
 * interface. `allowInsecureRequests` (needed for a loopback HTTP issuer) disables the TLS check
 * of openid-client for the whole configuration, so a loopback document could otherwise send the
 * client secret and the authorization code in clear text to a remote token endpoint.
 */
export function assertSecureEndpoints(metadata: Readonly<client.ServerMetadata>): void {
  for (const name of CHECKED_ENDPOINTS) {
    const value = metadata[name];
    if (value === undefined) {
      if (name === 'userinfo_endpoint') continue;
      throw new InsecureOidcConfigurationError(`the discovery document has no ${name}`);
    }
    if (typeof value !== 'string' || !isSecureOrLoopback(value)) {
      throw new InsecureOidcConfigurationError(
        `${name} must be an https:// URL (http:// only on localhost)`,
      );
    }
  }
}

/**
 * Lazily discovered OIDC provider configuration (`/.well-known/openid-configuration`).
 *
 * Discovery is attempted in the background at startup and cached once it succeeds. If the
 * identity provider is down, the server still starts: the failure is logged and discovery is
 * retried on the next login attempt. Concurrent callers share one discovery request.
 */
export class OidcProvider {
  private configuration: client.Configuration | undefined;
  private pending: Promise<client.Configuration> | undefined;

  constructor(
    readonly settings: OidcConfig,
    private readonly logger: Logger,
  ) {}

  /** Starts discovery without waiting for it; failures are only logged. */
  warmUp(): void {
    this.get().catch(() => {
      // Already logged by get(); the next login retries.
    });
  }

  /** The provider configuration, discovering it first if needed. */
  async get(): Promise<client.Configuration> {
    if (this.configuration) return this.configuration;
    this.pending ??= this.discover().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async discover(): Promise<client.Configuration> {
    const issuer = new URL(this.settings.issuer);
    try {
      if (!isSecureOrLoopback(issuer)) {
        // Also checked by loadConfig(); repeated here because it gates allowInsecureRequests.
        throw new InsecureOidcConfigurationError(
          'the issuer must be an https:// URL (http:// only on localhost)',
        );
      }
      const configuration = await client.discovery(
        issuer,
        this.settings.clientId,
        undefined,
        client.ClientSecretBasic(this.settings.clientSecret),
        {
          timeout: REQUEST_TIMEOUT_SECONDS,
          // Plain HTTP is only allowed for a loopback issuer (checked above); the advertised
          // endpoints are checked below, before the configuration is used.
          ...(issuer.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}),
        },
      );
      assertSecureEndpoints(configuration.serverMetadata());
      configuration.timeout = REQUEST_TIMEOUT_SECONDS;
      // By default openid-client trusts an ID token received from the token endpoint over TLS
      // without checking its signature (OIDC Core 3.1.3.7). Verify it against the JWKS anyway.
      client.enableNonRepudiationChecks(configuration);
      this.configuration = configuration;
      this.logger.info({ issuer: this.settings.issuer }, 'OIDC discovery succeeded');
      return configuration;
    } catch (error) {
      if (error instanceof InsecureOidcConfigurationError) {
        this.logger.error(
          { issuer: this.settings.issuer, reason: error.message },
          'OIDC provider configuration refused: login is unavailable',
        );
      } else {
        this.logger.warn(
          { issuer: this.settings.issuer, err: describeError(error) },
          'OIDC discovery failed; it will be retried on the next login',
        );
      }
      throw error;
    }
  }
}

/**
 * A loggable summary of an error from openid-client: message, code and the OAuth error fields.
 * Never includes request bodies, tokens or the client secret.
 */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  const summary: Record<string, unknown> = { name: error.name, message: error.message };
  const details = error as Error & { code?: unknown; error?: unknown; status?: unknown };
  if (typeof details.code === 'string') summary.code = details.code;
  if (typeof details.error === 'string') summary.error = details.error;
  if (typeof details.status === 'number') summary.status = details.status;
  if (error.cause instanceof Error) summary.cause = error.cause.message;
  return summary;
}
