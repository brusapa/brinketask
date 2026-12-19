// Real OIDC login through the test Pocket ID. Passkeys are avoided: a one-time access token from
// the Pocket ID admin API signs the user in to Pocket ID (/lc/<code>), then the app login runs.
import { expect, test, type Cookie } from '@playwright/test';
import {
  APP_URL,
  SESSION_COOKIE,
  loginToApp,
  newAppContext,
  revokeContextSessionCookie,
  signInToPocketId,
} from './helpers.js';

// Disable retained browser artifacts in this spec so the credential-bearing Pocket ID one-time
// login navigation (/lc/<code>) is never written to traces, screenshots, or videos on failure.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function sessionSetCookie(headers: string | null): string {
  const line = (headers ?? '')
    .split('\n')
    .find((header) => header.startsWith(`${SESSION_COOKIE}=`));
  if (!line) throw new Error(`missing ${SESSION_COOKIE} in Set-Cookie header`);
  return line;
}

test('alice (in group brinketask) signs in, sees her name and signs out', async ({ browser }) => {
  const context = await newAppContext(browser);
  let sessionCookie: Cookie | undefined;
  try {
    const page = await context.newPage();
    await signInToPocketId(page, 'alice');

    const callback = await loginToApp(page);
    expect(callback.status()).toBe(302);

    // Session cookie as sent by the server: __Host- prefix, HttpOnly, Secure, SameSite=Lax,
    // Path=/ and no Domain.
    const header = sessionSetCookie(await callback.headerValue('set-cookie'));
    const attributes = header
      .split(';')
      .slice(1)
      .map((attribute) => attribute.trim().toLowerCase());
    expect(attributes).toContain('httponly');
    expect(attributes).toContain('secure');
    expect(attributes).toContain('samesite=lax');
    expect(attributes).toContain('path=/');
    expect(attributes.some((attribute) => attribute.startsWith('domain='))).toBe(false);

    // ...and as stored by the browser (a host-only cookie for localhost).
    sessionCookie = (await context.cookies(APP_URL)).find((c) => c.name === SESSION_COOKIE);
    expect(sessionCookie).toMatchObject({
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    });

    await page.waitForURL(`${APP_URL}/`);
    await expect(page.getByText('Signed in as Alice Test')).toBeVisible();
    const me = await page.request.get('/api/v1/me');
    expect(me.status()).toBe(200);
    expect(await me.json()).toMatchObject({
      displayName: 'Alice Test',
      email: 'alice@example.com',
      timeZone: 'Europe/Madrid',
      locale: 'en',
    });

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect((await page.request.get('/api/v1/me')).status()).toBe(401);
  } finally {
    try {
      await revokeContextSessionCookie(context, sessionCookie);
    } finally {
      await context.close();
    }
  }
});

test('bob (in no group) gets 403 and no session', async ({ browser }) => {
  const context = await newAppContext(browser);
  try {
    const page = await context.newPage();
    await signInToPocketId(page, 'bob');

    const callback = await loginToApp(page);
    expect(callback.status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    expect((await context.cookies(APP_URL)).some((c) => c.name === SESSION_COOKIE)).toBe(false);
    expect((await page.request.get('/api/v1/me')).status()).toBe(401);
  } finally {
    try {
      await revokeContextSessionCookie(context);
    } finally {
      await context.close();
    }
  }
});
