// E2E verification of HTTP security headers and strict CSP enforcement in real Chromium.
// Uses the isolated ClockHarness (throwaway PostgreSQL 18 + FakeIdp + FakePushServer + built SPA)
// so it exercises real OIDC login, the auth error page, all main views, Radix dialogs, Service
// Worker registration (`/sw.js`), and an encrypted RFC 8291 test push without touching live pod
// devices or sessions.
import { expect, test, type Page, type Response } from '@playwright/test';
import { ClockHarness, signInViaFakeOidc } from './clock-harness.js';
import { apiGetJson, apiPostJson, newUuidV7 } from './helpers.js';

// Throwaway server + FakeIdp destroyed in `finally`, never live Pocket ID or live pod sessions.
test.use({ trace: 'retain-on-failure' });

interface CspViolation {
  url: string;
  violatedDirective: string;
  effectiveDirective: string;
  blockedURI: string;
  disposition: string;
}

const REQUIRED_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
];

function assertSecurityHeaders(headers: Record<string, string>, label: string): void {
  const csp = headers['content-security-policy'];
  expect(csp, `${label}: Content-Security-Policy`).toBeDefined();
  for (const directive of REQUIRED_CSP_DIRECTIVES) {
    expect(csp, `${label}: CSP directive ${directive}`).toContain(directive);
  }
  expect(csp, `${label}: CSP must not allow unsafe-eval`).not.toContain('unsafe-eval');
  expect(csp, `${label}: CSP must not use nonces`).not.toContain('nonce-');
  expect(headers['x-content-type-options'], `${label}: X-Content-Type-Options`).toBe('nosniff');
  expect(headers['referrer-policy'], `${label}: Referrer-Policy`).toBe('no-referrer');
  expect(headers['cross-origin-opener-policy'], `${label}: Cross-Origin-Opener-Policy`).toBe(
    'same-origin',
  );
  expect(headers['x-frame-options'], `${label}: X-Frame-Options`).toBe('DENY');
  const permissions = headers['permissions-policy'];
  expect(permissions, `${label}: Permissions-Policy`).toBeDefined();
  for (const feature of ['camera=()', 'microphone=()', 'geolocation=()', 'payment=()', 'usb=()']) {
    expect(permissions, `${label}: Permissions-Policy ${feature}`).toContain(feature);
  }
  expect(headers['strict-transport-security'], `${label}: app must not set HSTS`).toBeUndefined();
}

async function attachDiagnostics(
  page: Page,
  expectedOrigin: string,
): Promise<{
  violations: CspViolation[];
  consoleErrors: string[];
  policyWarnings: string[];
  pageErrors: string[];
}> {
  const violations: CspViolation[] = [];
  const consoleErrors: string[] = [];
  const policyWarnings: string[] = [];
  const pageErrors: string[] = [];

  await page.exposeFunction('__recordCspViolation', (violation: CspViolation) => {
    violations.push(violation);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const record = (window as unknown as { __recordCspViolation?: (v: CspViolation) => void })
        .__recordCspViolation;
      record?.({
        url: location.href,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
        blockedURI: event.blockedURI,
        disposition: event.disposition,
      });
    });
  });

  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error') {
      // Ignore expected 401/403 network status logs emitted by Chromium for unauthenticated /me or
      // denied /auth/callback checks.
      if (text.startsWith('Failed to load resource: the server responded with a status of 401')) {
        return;
      }
      if (text.startsWith('Failed to load resource: the server responded with a status of 403')) {
        return;
      }
      consoleErrors.push(text);
    } else if (
      msg.type() === 'warning' &&
      /permissions-policy|content security policy/i.test(text)
    ) {
      policyWarnings.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // Also assert headers on every app-origin response observed during navigation and API calls.
  page.on('response', (res: Response) => {
    if (new URL(res.url()).origin !== expectedOrigin) return;
    assertSecurityHeaders(res.headers(), `${res.request().method()} ${res.url()}`);
  });

  return { violations, consoleErrors, policyWarnings, pageErrors };
}

test('zero CSP violations and console errors across login, main views, dialogs, SW registration, and test push', async ({
  browser,
}) => {
  const harness = await ClockHarness.start('2026-06-15T10:00:00Z');
  const { publicUrl, fakeDevice } = harness.info;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
    timezoneId: 'Europe/Madrid',
  });

  try {
    const page = await context.newPage();
    const diag = await attachDiagnostics(page, new URL(publicUrl).origin);

    // 1. Unauthenticated SPA load + direct header checks on /sw.js, API, and 404.
    const landing = await page.goto(publicUrl);
    expect(landing?.status()).toBe(200);
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    const swRes = await page.request.get(`${publicUrl}/sw.js`);
    expect(swRes.status()).toBe(200);
    assertSecurityHeaders(swRes.headers(), 'GET /sw.js');
    expect(swRes.headers()['cache-control']).toBe('no-cache');

    const notFoundRes = await page.request.get(`${publicUrl}/api/v1/does-not-exist`);
    expect(notFoundRes.status()).toBe(404);
    assertSecurityHeaders(notFoundRes.headers(), 'GET /api/v1/does-not-exist');
    expect(notFoundRes.headers()['cache-control']).toBe('no-store');

    // 2. Denied OIDC login (bob -> 403 HTML error page with embedded <style>, zero CSP violations).
    expect(await signInViaFakeOidc(page, harness, 'bob')).toBe(403);
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();

    // 3. Allowed OIDC login (alice -> 302 callback -> Inbox).
    expect(await signInViaFakeOidc(page, harness, 'alice')).toBe(302);
    await page.waitForURL(`${publicUrl}/`);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const meRes = await page.request.get(`${publicUrl}/api/v1/me`);
    expect(meRes.status()).toBe(200);
    assertSecurityHeaders(meRes.headers(), 'GET /api/v1/me');
    expect(meRes.headers()['cache-control']).toBe('no-store');

    // Seed a colored list and dated task so inline color swatches, calendar popover, and views all render.
    const coloredList = await apiPostJson<{ id: string }>(
      page,
      '/api/v1/lists',
      { id: newUuidV7(), name: 'CSP Work', color: '#2563eb' },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: coloredList.id,
        title: 'CSP Today Task',
        dateKind: 'allday',
        dueDate: '2026-06-15',
      },
      201,
      publicUrl,
    );
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    // 4. Navigate across every main view and open a Radix Dialog (Search) to exercise
    //    `react-remove-scroll-bar` dynamic <style> injection under CSP.
    for (const viewName of ['Today', 'Tomorrow', 'Next 7 Days', 'Completed', 'Inbox']) {
      await page.getByRole('button', { name: viewName, exact: true }).click();
      await expect(page.getByRole('heading', { name: viewName }).first()).toBeVisible();
    }
    await page.getByRole('button', { name: 'CSP Work' }).click();
    await expect(page.getByRole('button', { name: /CSP Today Task/ })).toBeVisible();
    await page.getByRole('button', { name: /CSP Today Task/ }).click();
    await expect(page.getByRole('button', { name: 'Choose Due date' })).toBeVisible();
    await page.getByRole('button', { name: 'Choose Due date' }).click();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search query' }).fill('CSP Today');
    await expect(page.getByRole('dialog').getByText('CSP Today Task')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 5. Service Worker registration (/sw.js) succeeds under `worker-src 'self'` + `script-src 'self'`.
    const swState = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const active = reg.active ?? reg.installing ?? reg.waiting;
      return {
        scope: reg.scope,
        scriptURL: active?.scriptURL ?? null,
        state: active?.state ?? null,
      };
    });
    expect(swState.scope).toBe(`${publicUrl}/`);
    expect(swState.scriptURL).toBe(`${publicUrl}/sw.js`);
    expect(swState.state).toBe('activated');

    // 6. Test push in Settings (device subscription + Send test notification + encrypted payload).
    await apiPostJson(
      page,
      '/api/v1/push/subscriptions',
      {
        endpoint: fakeDevice.endpoint,
        keys: { p256dh: fakeDevice.p256dh, auth: fakeDevice.auth },
        deviceLabel: 'CSP E2E Browser',
      },
      201,
      publicUrl,
    );
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('CSP E2E Browser', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Send test notification', exact: true }).click();
    await expect(page.getByText('Attempted 1, accepted 1, failed 0, gone 0.')).toBeVisible();

    const payloads = await harness.getPushPayloads();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]!.payload).toMatchObject({ title: 'BrinkeTask test notification' });

    await page.getByRole('button', { name: 'Report', exact: true }).click();
    await expect(page.getByLabel('Report range')).toBeVisible();
    await expect(page.getByText('No reminders were scheduled during this period.')).toBeVisible();

    // 7. Sign out cleanly.
    const lists = await apiGetJson<{ lists: { id: string }[] }>(page, '/api/v1/lists');
    expect(lists.lists.length).toBeGreaterThanOrEqual(2);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    expect(diag.violations, 'CSP violations').toEqual([]);
    expect(diag.consoleErrors, 'console errors').toEqual([]);
    expect(diag.policyWarnings, 'policy console warnings').toEqual([]);
    expect(diag.pageErrors, 'uncaught page errors').toEqual([]);
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});

test('negative control: CSP actively blocks inline script execution in Chromium', async ({
  browser,
}) => {
  const harness = await ClockHarness.start('2026-06-15T10:00:00Z');
  const { publicUrl } = harness.info;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
  });

  try {
    const page = await context.newPage();
    await page.goto(publicUrl);
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    const result = await page.evaluate(
      () =>
        new Promise<{ ran: boolean; directive: string | null }>((resolve) => {
          (window as unknown as { __inlineScriptRan?: boolean }).__inlineScriptRan = false;
          let directive: string | null = null;
          document.addEventListener(
            'securitypolicyviolation',
            (event) => {
              directive = event.effectiveDirective;
            },
            { once: true },
          );
          const script = document.createElement('script');
          script.textContent = 'window.__inlineScriptRan = true;';
          document.head.appendChild(script);
          setTimeout(() => {
            resolve({
              ran: Boolean(
                (window as unknown as { __inlineScriptRan?: boolean }).__inlineScriptRan,
              ),
              directive,
            });
          }, 100);
        }),
    );

    expect(result.ran).toBe(false);
    expect(result.directive).toMatch(/^script-src/);
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});
