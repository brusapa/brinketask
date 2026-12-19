// Standalone helper launched in a child Node process by the worker-scoped `aliceSessionCookie`
// fixture in `helpers.ts`. Running the credential-bearing Pocket ID `/lc/<code>` login outside
// Playwright's test runner guarantees that retained failure artifacts (traces, screenshots, video)
// for flow specs never record the one-time credential navigation.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const APP_URL = 'http://localhost:8080';
const POCKET_ID_URL = 'http://localhost:1411';
const POCKET_ID_API = 'http://127.0.0.1:1411';
const SESSION_COOKIE = '__Host-brinketask-session';
const stateDir = resolve(import.meta.dirname, '../.state');

function apiKey() {
  return readFileSync(resolve(stateDir, 'pocket-id-api-key'), 'utf8').trim();
}

async function pocketId(path, init = {}) {
  const response = await fetch(`${POCKET_ID_API}${path}`, {
    ...init,
    headers: {
      'X-API-Key': apiKey(),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${response.status}`);
  }
  return response.json();
}

async function oneTimeLoginUrl(username) {
  const users = await pocketId(
    `/api/users?search=${encodeURIComponent(username)}&pagination[limit]=100`,
  );
  const user = users.data.find((candidate) => candidate.username === username);
  if (!user) throw new Error(`Pocket ID user ${username} not found; run dev/testenv/seed.sh`);
  const { token } = await pocketId(`/api/users/${user.id}/one-time-access-token`, {
    method: 'POST',
    body: JSON.stringify({ ttl: '16m' }),
  });
  return `${POCKET_ID_URL}/lc/${token}`;
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      baseURL: APP_URL,
      viewport: { width: 1280, height: 840 },
    });
    try {
      const page = await context.newPage();
      const loginUrl = await oneTimeLoginUrl('alice');
      const redeemed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith('/api/one-time-access-token/') &&
          response.request().method() === 'POST',
      );
      try {
        await page.goto(loginUrl);
      } catch {
        redeemed.catch(() => {});
        throw new Error('Pocket ID one-time login navigation failed for alice');
      }
      let redeemRes;
      try {
        redeemRes = await redeemed;
      } catch {
        throw new Error('Pocket ID one-time login redemption did not complete for alice');
      }
      if (redeemRes.status() !== 200) {
        throw new Error(
          `Pocket ID one-time login redemption returned HTTP ${redeemRes.status()} for alice`,
        );
      }

      const callback = page.waitForResponse((response) =>
        response.url().startsWith(`${APP_URL}/auth/callback`),
      );
      await page.goto('/');
      await page.getByRole('link', { name: 'Sign in' }).click();
      const consent = page.getByRole('button', { name: 'Sign in', exact: true });
      const first = await Promise.race([
        callback.then(() => 'callback'),
        consent.waitFor({ state: 'visible' }).then(() => 'consent'),
      ]);
      if (first === 'consent') await consent.click();
      const callbackRes = await callback;
      if (callbackRes.status() !== 302) {
        throw new Error(`OIDC /auth/callback returned HTTP ${callbackRes.status()} for alice`);
      }
      await page.waitForURL(`${APP_URL}/`);

      const cookie = (await context.cookies(APP_URL)).find((c) => c.name === SESSION_COOKIE);
      if (!cookie) throw new Error(`missing ${SESSION_COOKIE} after OIDC login`);
      process.stdout.write(`${JSON.stringify(cookie)}\n`);
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : 'Pocket ID login helper failed';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
