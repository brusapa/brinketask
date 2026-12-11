import type { Context } from 'hono';
import { Hono } from 'hono';
import * as client from 'openid-client';
import type { Db } from '../db/client.js';
import { dbOperation } from '../db/errors.js';
import type { AppEnv } from '../http/env.js';
import type { Logger } from '../logger.js';
import {
  clearLoginBindingCookie,
  clearSessionCookie,
  getLoginBindingCookie,
  getSessionCookie,
  setLoginBindingCookie,
  setSessionCookie,
} from './cookies.js';
import { DEFAULT_SESSION_POLICY, type SessionPolicy } from './expiry.js';
import { consumeLoginState, saveLoginState } from './login-states.js';
import { describeError, OIDC_SCOPES, type OidcProvider } from './oidc.js';
import { renderErrorPage, type ErrorPage } from './pages.js';
import { sanitizeRedirectTo } from './redirect.js';
import { createSession, deleteSessionByToken } from './sessions.js';
import { hashToken, isTokenShaped, randomToken } from './tokens.js';
import { upsertUserOnLogin } from './users.js';

export interface AuthDeps {
  db: Db;
  logger: Logger;
  /** `undefined` when no identity provider is configured: nobody can log in. */
  oidc: OidcProvider | undefined;
  defaultTimeZone: string;
  /** Client IP of a request (honouring only trusted proxies), stored in `sessions.ip`. */
  clientIp: (c: Context) => string | null;
  now: () => Date;
  sessionPolicy?: SessionPolicy;
}

const MAX_USER_AGENT_LENGTH = 512;

const errorPages = {
  notConfigured: { title: 'auth.error.notConfigured.title', body: 'auth.error.notConfigured.body' },
  idpUnavailable: {
    title: 'auth.error.idpUnavailable.title',
    body: 'auth.error.idpUnavailable.body',
    retry: true,
  },
  expired: { title: 'auth.error.expired.title', body: 'auth.error.expired.body', retry: true },
  failed: { title: 'auth.error.failed.title', body: 'auth.error.failed.body', retry: true },
  forbidden: { title: 'auth.error.forbidden.title', body: 'auth.error.forbidden.body' },
} satisfies Record<string, ErrorPage>;

function errorPage(c: Context, status: 400 | 403 | 503, page: ErrorPage) {
  return c.html(renderErrorPage(page), status);
}

/**
 * The `groups` claim of a claim set: `'absent'` when the claim is not there at all, `'malformed'`
 * when it is present but not a string or an array of strings (`null`, an object, an array with
 * other items...), otherwise the list of group names. Only an absent claim may be looked up
 * elsewhere (userinfo); a malformed one denies the login.
 */
export function readGroups(claims: Record<string, unknown>): string[] | 'absent' | 'malformed' {
  if (!Object.hasOwn(claims, 'groups') || claims.groups === undefined) return 'absent';
  const value = claims.groups;
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every((group) => typeof group === 'string')) {
    return value;
  }
  return 'malformed';
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** `/auth/login`, `/auth/callback` and `/auth/logout`. */
export function createAuthRoutes(deps: AuthDeps) {
  const { db, logger, oidc, now } = deps;
  const policy = deps.sessionPolicy ?? DEFAULT_SESSION_POLICY;
  const routes = new Hono<AppEnv>();

  routes.use(async (c, next) => {
    await next();
    // Login responses carry codes and one-time values: never cache them, never leak the URL.
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
  });

  routes.get('/login', async (c) => {
    if (!oidc) return errorPage(c, 503, errorPages.notConfigured);
    let configuration: client.Configuration;
    try {
      configuration = await oidc.get();
    } catch {
      return errorPage(c, 503, errorPages.idpUnavailable);
    }

    const binding = randomToken();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const pkceVerifier = client.randomPKCECodeVerifier();
    const codeChallenge = await client.calculatePKCECodeChallenge(pkceVerifier);
    await saveLoginState(
      db,
      {
        state,
        browserBindingHash: hashToken(binding),
        nonce,
        pkceVerifier,
        redirectTo: sanitizeRedirectTo(c.req.query('redirect_to')),
      },
      now(),
    );
    setLoginBindingCookie(c, binding);
    const authorizationUrl = client.buildAuthorizationUrl(configuration, {
      redirect_uri: oidc.settings.redirectUri,
      scope: OIDC_SCOPES,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return c.redirect(authorizationUrl.href, 302);
  });

  routes.get('/callback', async (c) => {
    if (!oidc) return errorPage(c, 503, errorPages.notConfigured);
    const binding = getLoginBindingCookie(c);
    const state = c.req.query('state');

    // Consume and validate the state first, whatever the outcome: a login state is single-use,
    // and nothing else about the callback (including an `error=` from the identity provider,
    // which must echo the state too) is trusted before it is bound to this browser.
    const loginState =
      state !== undefined && isTokenShaped(binding)
        ? await consumeLoginState(db, state, hashToken(binding), now())
        : null;
    if (!loginState) {
      // The binding cookie is left alone: an unrelated or forged callback (even a cross-site
      // subresource request) must not cancel a login that is still pending in this browser.
      logger.info(
        { hasState: state !== undefined, hasBinding: binding !== undefined },
        'login callback with an unknown, expired, used or foreign state',
      );
      return errorPage(c, 400, errorPages.expired);
    }
    clearLoginBindingCookie(c);

    const idpError = c.req.query('error');
    if (idpError !== undefined) {
      const code = /^[a-z_]{1,64}$/.test(idpError) ? idpError : 'unknown';
      logger.info({ error: code }, 'the identity provider returned an error to the login callback');
      return errorPage(c, 400, {
        title: 'auth.error.denied.title',
        body: 'auth.error.denied.body',
        values: { code },
        retry: true,
      });
    }

    let configuration: client.Configuration;
    try {
      configuration = await oidc.get();
    } catch {
      return errorPage(c, 503, errorPages.idpUnavailable);
    }

    // The callback URL as the identity provider redirected to it. Built from the configured
    // redirect URI (not from Host/X-Forwarded-* headers) so it matches the authorization request.
    const currentUrl = new URL(oidc.settings.redirectUri);
    currentUrl.search = new URL(c.req.url).search;

    let claims: client.IDToken;
    let groups: string[] | 'absent' | 'malformed';
    let profile: Record<string, unknown>;
    try {
      const tokens = await client.authorizationCodeGrant(configuration, currentUrl, {
        pkceCodeVerifier: loginState.pkceVerifier,
        expectedState: loginState.state,
        expectedNonce: loginState.nonce,
        idTokenExpected: true,
      });
      const idTokenClaims = tokens.claims();
      if (!idTokenClaims) throw new Error('the token response has no ID token');
      claims = idTokenClaims;
      profile = { ...claims };
      groups = readGroups(claims);
      if (groups === 'absent') {
        // The ID token has no groups claim: ask the userinfo endpoint (Pocket ID puts the claim
        // in both). The subject must match the ID token's. A present but malformed claim is not
        // looked up elsewhere: it denies the login below.
        const userInfo = await client.fetchUserInfo(configuration, tokens.access_token, claims.sub);
        groups = readGroups(userInfo);
        profile = { ...userInfo, ...claims };
      }
    } catch (error) {
      logger.warn({ err: describeError(error) }, 'OIDC login failed');
      return errorPage(c, 400, errorPages.failed);
    }

    const allowedGroup = oidc.settings.allowedGroup;
    if (typeof groups === 'string' || !groups.includes(allowedGroup)) {
      logger.info(
        {
          issuer: claims.iss,
          subject: claims.sub,
          allowedGroup,
          ...(typeof groups === 'string' ? { groupsClaim: groups } : {}),
        },
        'login denied: the user is not in the allowed group',
      );
      return errorPage(c, 403, errorPages.forbidden);
    }

    const loginAt = now();
    const previousToken = getSessionCookie(c);
    const userAgent = c.req.header('user-agent')?.slice(0, MAX_USER_AGENT_LENGTH) ?? null;
    const ip = deps.clientIp(c);
    const { userId, created, session } = await dbOperation('login.transaction', () =>
      db.transaction(async (tx) => {
        const user = await upsertUserOnLogin(
          tx,
          {
            issuer: claims.iss,
            subject: claims.sub,
            email: optionalString(profile.email),
            displayName: optionalString(profile.name) ?? optionalString(profile.preferred_username),
          },
          { defaultTimeZone: deps.defaultTimeZone, now: loginAt },
        );
        // Session rotation: whatever session this browser had is replaced by a new one.
        await deleteSessionByToken(tx, previousToken);
        const newSession = await createSession(
          tx,
          { userId: user.userId, now: loginAt, userAgent, ip },
          policy,
        );
        return { ...user, session: newSession };
      }),
    );

    logger.info({ userId, newUser: created }, 'login succeeded');
    setSessionCookie(
      c,
      session.token,
      (session.absoluteExpiresAt.getTime() - loginAt.getTime()) / 1000,
    );
    return c.redirect(loginState.redirectTo, 302);
  });

  routes.post('/logout', async (c) => {
    await deleteSessionByToken(db, getSessionCookie(c));
    clearSessionCookie(c);
    return c.body(null, 204);
  });

  return routes;
}
