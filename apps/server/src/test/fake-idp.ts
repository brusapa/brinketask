// A minimal in-process OpenID Connect provider for the integration tests: discovery, JWKS, an
// authorization step driven by the test (no UI), the token endpoint with PKCE (S256) and client
// secret checks, and userinfo. ID tokens are RS256-signed with jose. Test-only code.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';

export interface FakeUser {
  sub: string;
  email?: string;
  name?: string;
  /** `undefined` omits the claim. */
  groups?: string[] | undefined;
}

/** Ways to tamper with the ID token of one authorization, to test the relying party's checks. */
export interface IdTokenOverrides {
  iss?: string;
  aud?: string;
  nonce?: string;
  /** Seconds relative to now. */
  expiresIn?: number;
  /** Sign with a key that is not in the JWKS. */
  foreignKey?: boolean;
  /** Leave the groups claim out of the ID token (userinfo still has it). */
  groupsOnlyInUserinfo?: boolean;
  /** Raw value of the ID token's groups claim, malformed or not (`undefined` leaves it out). */
  idTokenGroups?: unknown;
  /** Raw value of the userinfo groups claim (`undefined` leaves it out). */
  userinfoGroups?: unknown;
}

interface PendingCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string;
  user: FakeUser;
  overrides: IdTokenOverrides;
}

export interface FakeIdp {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** When false, every endpoint answers 503 (identity provider down). */
  available: boolean;
  /** Number of discovery requests served. */
  discoveryRequests: number;
  /** Number of userinfo requests served. */
  userinfoRequests: number;
  /** Fields merged into the discovery document (e.g. a misconfigured endpoint). */
  metadataOverrides: Record<string, unknown>;
  /**
   * Plays the browser at the authorization endpoint: validates the authorization request and
   * returns the callback URL (redirect URI + code, state and iss) the provider would redirect to.
   */
  authorize(authorizationUrl: string, user: FakeUser, overrides?: IdTokenOverrides): URL;
  close(): Promise<void>;
}

const base64url = (data: Buffer) => data.toString('base64url');

export async function startFakeIdp(
  options: { clientId?: string; clientSecret?: string } = {},
): Promise<FakeIdp> {
  const clientId = options.clientId ?? 'brinketask-test';
  const clientSecret = options.clientSecret ?? base64url(randomBytes(24));
  const signing = await generateKeyPair('RS256', { extractable: true });
  const foreign = await generateKeyPair('RS256');
  const kid = 'test-key';
  const publicJwk: JWK = { ...(await exportJWK(signing.publicKey)), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, { user: FakeUser; overrides: IdTokenOverrides }>();

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${port}`;

  const idp: FakeIdp = {
    issuer,
    clientId,
    clientSecret,
    available: true,
    discoveryRequests: 0,
    userinfoRequests: 0,
    metadataOverrides: {},
    authorize(authorizationUrl, user, overrides = {}) {
      const url = new URL(authorizationUrl);
      if (`${url.origin}${url.pathname}` !== `${issuer}/authorize`) {
        throw new Error(`unexpected authorization endpoint: ${url.origin}${url.pathname}`);
      }
      const params = url.searchParams;
      const expect = (name: string, value: string) => {
        if (params.get(name) !== value) throw new Error(`authorization request: bad ${name}`);
      };
      expect('response_type', 'code');
      expect('client_id', clientId);
      expect('code_challenge_method', 'S256');
      const redirectUri = params.get('redirect_uri');
      const state = params.get('state');
      const nonce = params.get('nonce');
      const codeChallenge = params.get('code_challenge');
      const scopes = new Set((params.get('scope') ?? '').split(' '));
      for (const scope of ['openid', 'profile', 'email', 'groups']) {
        if (!scopes.has(scope)) throw new Error(`authorization request: missing scope ${scope}`);
      }
      if (!redirectUri || !state || !nonce || !codeChallenge) {
        throw new Error('authorization request: missing parameters');
      }
      const code = base64url(randomBytes(16));
      codes.set(code, { clientId, redirectUri, codeChallenge, nonce, user, overrides });
      const callback = new URL(redirectUri);
      callback.searchParams.set('code', code);
      callback.searchParams.set('state', state);
      callback.searchParams.set('iss', issuer);
      return callback;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };

  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }

  function claimsOf(user: FakeUser): Record<string, unknown> {
    return {
      sub: user.sub,
      ...(user.email === undefined ? {} : { email: user.email, email_verified: true }),
      ...(user.name === undefined ? {} : { name: user.name }),
      ...(user.groups === undefined ? {} : { groups: user.groups }),
    };
  }

  async function idToken(pending: PendingCode): Promise<string> {
    const { overrides } = pending;
    const now = Math.floor(Date.now() / 1000);
    const claims = claimsOf(pending.user);
    if (overrides.groupsOnlyInUserinfo) delete claims.groups;
    if ('idTokenGroups' in overrides) {
      if (overrides.idTokenGroups === undefined) delete claims.groups;
      else claims.groups = overrides.idTokenGroups;
    }
    const key: CryptoKey = overrides.foreignKey ? foreign.privateKey : signing.privateKey;
    return new SignJWT({ ...claims, nonce: overrides.nonce ?? pending.nonce })
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
      .setIssuer(overrides.iss ?? issuer)
      .setAudience(overrides.aud ?? pending.clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + (overrides.expiresIn ?? 300))
      .sign(key);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (!idp.available) return json(res, 503, { error: 'temporarily_unavailable' });
    const url = new URL(req.url ?? '/', issuer);
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /.well-known/openid-configuration':
        idp.discoveryRequests++;
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
          authorization_response_iss_parameter_supported: true,
          scopes_supported: ['openid', 'profile', 'email', 'groups'],
          ...idp.metadataOverrides,
        });
      case 'GET /jwks':
        return json(res, 200, { keys: [publicJwk] });
      case 'POST /token': {
        // RFC 6749 §2.3.1: both parts are form-urlencoded before the Base64 step.
        const [scheme, encoded = ''] = (req.headers.authorization ?? '').split(' ');
        const [id = '', secret = ''] = Buffer.from(encoded, 'base64')
          .toString('utf8')
          .split(':')
          .map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
        if (scheme !== 'Basic' || id !== clientId || secret !== clientSecret) {
          return json(res, 401, { error: 'invalid_client' });
        }
        const form = new URLSearchParams(await readBody(req));
        const code = form.get('code') ?? '';
        const pending = codes.get(code);
        codes.delete(code);
        if (!pending || form.get('grant_type') !== 'authorization_code') {
          return json(res, 400, { error: 'invalid_grant' });
        }
        if (form.get('redirect_uri') !== pending.redirectUri) {
          return json(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri' });
        }
        const verifier = form.get('code_verifier') ?? '';
        const challenge = base64url(createHash('sha256').update(verifier).digest());
        if (challenge !== pending.codeChallenge) {
          return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
        }
        const accessToken = base64url(randomBytes(24));
        accessTokens.set(accessToken, { user: pending.user, overrides: pending.overrides });
        return json(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: await idToken(pending),
        });
      }
      case 'GET /userinfo': {
        idp.userinfoRequests++;
        const grant = accessTokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
        if (!grant) return json(res, 401, { error: 'invalid_token' });
        const claims = claimsOf(grant.user);
        if ('userinfoGroups' in grant.overrides) {
          if (grant.overrides.userinfoGroups === undefined) delete claims.groups;
          else claims.groups = grant.overrides.userinfoGroups;
        }
        return json(res, 200, claims);
      }
      default:
        return json(res, 404, { error: 'not_found' });
    }
  }

  return idp;
}
