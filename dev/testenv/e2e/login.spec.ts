// Real OIDC login through the test Pocket ID. Passkeys are avoided: a one-time access token from
// the Pocket ID admin API signs the user in to Pocket ID (/lc/<code>), then the app login runs.
import { expect, test } from '@playwright/test';
import { APP_URL, runLoginCallbackFlow, signInToPocketId } from './helpers.js';

// Disable retained browser artifacts in this spec so the credential-bearing Pocket ID one-time
// login navigation (/lc/<code>) is never written to traces, screenshots, or videos on failure.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('alice (in group brinketask) signs in, sees her name and signs out', async ({ browser }) => {
  await runLoginCallbackFlow(browser, {
    beforeLogin: (page) => signInToPocketId(page, 'alice'),
    expectedOutcome: 'session',
    afterCallback: async ({ page }) => {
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

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
      expect((await page.request.get('/api/v1/me')).status()).toBe(401);
    },
  });
});

test('bob (in no group) gets 403 and no session', async ({ browser }) => {
  await runLoginCallbackFlow(browser, {
    beforeLogin: (page) => signInToPocketId(page, 'bob'),
    expectedOutcome: 'forbidden',
    afterCallback: async ({ page }) => {
      await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
      expect((await page.request.get('/api/v1/me')).status()).toBe(401);
    },
  });
});
