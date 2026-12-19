// E2E verification of HTTP security headers and strict CSP enforcement in real Chromium.
// Uses the isolated ClockHarness (throwaway PostgreSQL 18 + FakeIdp + FakePushServer + built SPA)
// so it exercises real OIDC login, the auth error page, all main views, Radix dialogs, Service
// Worker registration (`/sw.js`) with initialization-time worker CDP diagnostics, and real
// Service Worker push delivery (`ServiceWorker.deliverPushMessage`) without touching live pod
// devices or sessions.
import { expect, test, type CDPSession, type Page, type Response } from '@playwright/test';
import { ClockHarness, signInViaFakeOidc } from './clock-harness.js';
import { apiGetJson, apiPostJson, newUuidV7 } from './helpers.js';

// Throwaway server + FakeIdp destroyed in `finally`, never live Pocket ID or live pod sessions.
// Use full headless Chromium (`channel: 'chromium'`, matching `dev/testenv/check-web-push.mjs`)
// so Notification permission grants and `ServiceWorker.deliverPushMessage` work end-to-end.
test.use({ trace: 'retain-on-failure', channel: 'chromium' });

interface CspViolation {
  url: string;
  violatedDirective: string;
  effectiveDirective: string;
  blockedURI: string;
  disposition: string;
}

interface WorkerCspIssue {
  violatedDirective: string;
  blockedURL?: string;
  violationType: string;
  isReportOnly: boolean;
}

interface WorkerDiagnostics {
  attachedUrls: string[];
  violations: CspViolation[];
  cspIssues: WorkerCspIssue[];
  consoleErrors: string[];
  logErrors: string[];
  exceptions: string[];
  workerErrors: string[];
}

const EXPECTED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

const EXPECTED_PERMISSIONS_POLICY =
  'accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), ' +
  'fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), ' +
  'midi=(), payment=(), picture-in-picture=(), serial=(), usb=()';

function assertSecurityHeaders(headers: Record<string, string>, label: string): void {
  expect(headers['content-security-policy'], `${label}: Content-Security-Policy`).toBe(
    EXPECTED_CSP,
  );
  expect(headers['x-content-type-options'], `${label}: X-Content-Type-Options`).toBe('nosniff');
  expect(headers['referrer-policy'], `${label}: Referrer-Policy`).toBe('no-referrer');
  expect(headers['cross-origin-opener-policy'], `${label}: Cross-Origin-Opener-Policy`).toBe(
    'same-origin',
  );
  expect(headers['permissions-policy'], `${label}: Permissions-Policy`).toBe(
    EXPECTED_PERMISSIONS_POLICY,
  );
  expect(headers['x-frame-options'], `${label}: X-Frame-Options`).toBe('DENY');
  expect(headers['strict-transport-security'], `${label}: app must not set HSTS`).toBeUndefined();
}

/**
 * Attaches to every Service Worker target for `expectedOrigin` at initialization time (paused
 * before `/sw.js` evaluates) so CSP violations, Audits CSP issues, console/log errors, and
 * uncaught exceptions inside the worker are observed from line 0 through push handling.
 */
async function attachServiceWorkerDiagnostics(
  cdp: CDPSession,
  expectedOrigin: string,
): Promise<WorkerDiagnostics> {
  const attachedUrls: string[] = [];
  const violations: CspViolation[] = [];
  const cspIssues: WorkerCspIssue[] = [];
  const consoleErrors: string[] = [];
  const logErrors: string[] = [];
  const exceptions: string[] = [];
  const workerErrors: string[] = [];

  const trackedSessions = new Set<string>();
  let nextCmdId = 1;

  const sendToWorker = (
    sessionId: string,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<void> => {
    const id = nextCmdId++;
    return cdp
      .send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify(params ? { id, method, params } : { id, method }),
      })
      .then(() => undefined);
  };

  cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    if (!trackedSessions.has(sessionId)) return;
    let parsed: { method?: string; params?: Record<string, unknown> };
    try {
      parsed = JSON.parse(message) as { method?: string; params?: Record<string, unknown> };
    } catch {
      return;
    }
    if (!parsed.method || !parsed.params) return;

    if (
      parsed.method === 'Runtime.bindingCalled' &&
      parsed.params.name === '__recordWorkerCspViolation' &&
      typeof parsed.params.payload === 'string'
    ) {
      try {
        violations.push(JSON.parse(parsed.params.payload) as CspViolation);
      } catch {
        violations.push({
          url: expectedOrigin,
          violatedDirective: 'parse-error',
          effectiveDirective: 'parse-error',
          blockedURI: parsed.params.payload,
          disposition: 'enforce',
        });
      }
      return;
    }

    if (parsed.method === 'Audits.issueAdded') {
      const issue = parsed.params.issue as
        | {
            code?: string;
            details?: {
              contentSecurityPolicyIssueDetails?: {
                violatedDirective?: string;
                blockedURL?: string;
                contentSecurityPolicyViolationType?: string;
                isReportOnly?: boolean;
              };
            };
          }
        | undefined;
      if (issue?.code === 'ContentSecurityPolicyIssue') {
        const details = issue.details?.contentSecurityPolicyIssueDetails;
        cspIssues.push({
          violatedDirective: details?.violatedDirective ?? 'unknown',
          ...(details?.blockedURL ? { blockedURL: details.blockedURL } : {}),
          violationType: details?.contentSecurityPolicyViolationType ?? 'unknown',
          isReportOnly: Boolean(details?.isReportOnly),
        });
      }
      return;
    }

    if (parsed.method === 'Log.entryAdded') {
      const entry = parsed.params.entry as
        { source?: string; level?: string; text?: string } | undefined;
      const text = entry?.text ?? '';
      if (
        entry?.level === 'error' ||
        entry?.source === 'security' ||
        /content security policy|permissions-policy/i.test(text)
      ) {
        logErrors.push(`[${entry?.source ?? 'unknown'}/${entry?.level ?? 'unknown'}] ${text}`);
      }
      return;
    }

    if (parsed.method === 'Runtime.consoleAPICalled') {
      const type = typeof parsed.params.type === 'string' ? parsed.params.type : '';
      const args = (parsed.params.args as { value?: unknown; description?: string }[]) ?? [];
      const text = args
        .map((a) => {
          if (typeof a.description === 'string') return a.description;
          if (
            typeof a.value === 'string' ||
            typeof a.value === 'number' ||
            typeof a.value === 'boolean'
          ) {
            return String(a.value);
          }
          return '';
        })
        .join(' ');
      if (
        type === 'error' ||
        (type === 'warning' && /content security policy|permissions-policy/i.test(text))
      ) {
        consoleErrors.push(text);
      }
      return;
    }

    if (parsed.method === 'Runtime.exceptionThrown') {
      const details = parsed.params.exceptionDetails as
        { text?: string; exception?: { description?: string } } | undefined;
      exceptions.push(details?.exception?.description ?? details?.text ?? 'worker exception');
    }
  });

  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo, waitingForDebugger }) => {
    void (async () => {
      try {
        if (
          targetInfo.type === 'service_worker' &&
          targetInfo.url.startsWith(`${expectedOrigin}/`)
        ) {
          trackedSessions.add(sessionId);
          attachedUrls.push(targetInfo.url);
          await sendToWorker(sessionId, 'Runtime.enable');
          await sendToWorker(sessionId, 'Log.enable');
          await sendToWorker(sessionId, 'Audits.enable');
          await sendToWorker(sessionId, 'Runtime.addBinding', {
            name: '__recordWorkerCspViolation',
          });
          await sendToWorker(sessionId, 'Runtime.evaluate', {
            expression: `(() => {
              self.addEventListener('securitypolicyviolation', (event) => {
                const record = self.__recordWorkerCspViolation;
                if (typeof record === 'function') {
                  record(JSON.stringify({
                    url: self.location.href,
                    violatedDirective: event.violatedDirective,
                    effectiveDirective: event.effectiveDirective,
                    blockedURI: event.blockedURI,
                    disposition: event.disposition,
                  }));
                }
              });
            })()`,
          });
        }
      } catch (error) {
        workerErrors.push(
          `failed to instrument service worker target: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        if (waitingForDebugger) {
          await sendToWorker(sessionId, 'Runtime.runIfWaitingForDebugger').catch(() => undefined);
        }
      }
    })();
  });

  cdp.on('ServiceWorker.workerErrorReported', (event) => {
    workerErrors.push(event.errorMessage.errorMessage);
  });

  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: false,
    filter: [{ type: 'service_worker', exclude: false }],
  });

  return {
    attachedUrls,
    violations,
    cspIssues,
    consoleErrors,
    logErrors,
    exceptions,
    workerErrors,
  };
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
  // Label with method + pathname only so OIDC callback query parameters (code/state) are never printed.
  page.on('response', (res: Response) => {
    const parsedUrl = new URL(res.url());
    if (parsedUrl.origin !== expectedOrigin) return;
    assertSecurityHeaders(res.headers(), `${res.request().method()} ${parsedUrl.pathname}`);
  });

  return { violations, consoleErrors, policyWarnings, pageErrors };
}

test('zero CSP violations and console errors across login, main views, dialogs, SW registration, and real SW push delivery', async ({
  browser,
}) => {
  const harness = await ClockHarness.start('2026-06-15T10:00:00Z');
  const { publicUrl, fakeDevice } = harness.info;
  const origin = new URL(publicUrl).origin;
  const context = await browser.newContext({
    baseURL: publicUrl,
    permissions: ['notifications'],
    viewport: { width: 1280, height: 840 },
    timezoneId: 'Europe/Madrid',
  });
  await context.grantPermissions(['notifications'], { origin });

  try {
    const page = await context.newPage();
    const diag = await attachDiagnostics(page, origin);

    const pageCdp = await context.newCDPSession(page);
    const workerDiag = await attachServiceWorkerDiagnostics(pageCdp, origin);
    let swRegistrationId: string | undefined;
    pageCdp.on('ServiceWorker.workerRegistrationUpdated', (event) => {
      const match = event.registrations.find((reg) => reg.scopeURL === `${origin}/`);
      if (match) swRegistrationId = match.registrationId;
    });
    await pageCdp.send('ServiceWorker.enable');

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

    // 2. Denied OIDC login (bob -> 403 HTML error page, zero CSP violations).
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
    const swReadyPromise =
      context.serviceWorkers().length > 0
        ? Promise.resolve(context.serviceWorkers()[0]!)
        : context.waitForEvent('serviceworker');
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
    const worker = await swReadyPromise;
    expect(worker.url()).toBe(`${publicUrl}/sw.js`);
    await expect.poll(() => workerDiag.attachedUrls).toContain(`${publicUrl}/sw.js`);
    await expect.poll(() => swRegistrationId).toBeTruthy();

    // 6. Test push in Settings -> capture encrypted server payload -> deliver to real registered
    //    Service Worker via CDP `ServiceWorker.deliverPushMessage` -> assert notification shown.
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
    const pushPayload = payloads[0]!.payload;
    expect(pushPayload).toMatchObject({
      title: 'BrinkeTask test notification',
      body: 'Push notifications are working on this device.',
    });

    await pageCdp.send('ServiceWorker.deliverPushMessage', {
      origin,
      registrationId: swRegistrationId!,
      data: JSON.stringify(pushPayload),
    });

    const shownNotification = await worker.evaluate(async () => {
      const sw = globalThis as unknown as {
        Notification: { permission: string };
        registration: {
          scope: string;
          getNotifications(): Promise<
            { title: string; body: string; tag: string; close(): void }[]
          >;
        };
      };
      for (let i = 0; i < 100; i++) {
        const notifications = await sw.registration.getNotifications();
        const first = notifications[0];
        if (first) {
          const snapshot = { title: first.title, body: first.body, tag: first.tag };
          first.close();
          return snapshot;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(
        `Timed out waiting for Service Worker notification (permission=${sw.Notification.permission}, scope=${sw.registration.scope})`,
      );
    });
    expect(shownNotification).toEqual({
      title: 'BrinkeTask test notification',
      body: 'Push notifications are working on this device.',
      tag: pushPayload.tag,
    });

    await page.getByRole('button', { name: 'Report', exact: true }).click();
    await expect(page.getByLabel('Report range')).toBeVisible();
    await expect(page.getByText('No reminders were scheduled during this period.')).toBeVisible();

    // 7. Sign out cleanly.
    const lists = await apiGetJson<{ lists: { id: string }[] }>(page, '/api/v1/lists');
    expect(lists.lists.length).toBeGreaterThanOrEqual(2);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    expect(diag.violations, 'page CSP violations').toEqual([]);
    expect(diag.consoleErrors, 'page console errors').toEqual([]);
    expect(diag.policyWarnings, 'page policy console warnings').toEqual([]);
    expect(diag.pageErrors, 'uncaught page errors').toEqual([]);
    expect(workerDiag.violations, 'service worker CSP violations').toEqual([]);
    expect(workerDiag.cspIssues, 'service worker CDP CSP issues').toEqual([]);
    expect(workerDiag.consoleErrors, 'service worker console errors').toEqual([]);
    expect(workerDiag.logErrors, 'service worker log errors').toEqual([]);
    expect(workerDiag.exceptions, 'service worker uncaught exceptions').toEqual([]);
    expect(workerDiag.workerErrors, 'service worker reported errors').toEqual([]);
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});

test('negative controls: CSP actively blocks inline scripts in pages and eval inside the service worker', async ({
  browser,
}) => {
  const harness = await ClockHarness.start('2026-06-15T10:00:00Z');
  const { publicUrl } = harness.info;
  const origin = new URL(publicUrl).origin;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
  });

  try {
    const page = await context.newPage();
    const pageCdp = await context.newCDPSession(page);
    const workerDiag = await attachServiceWorkerDiagnostics(pageCdp, origin);
    await pageCdp.send('ServiceWorker.enable');
    await page.goto(publicUrl);
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

    // 1. Page negative control: resolve directly from the matching `securitypolicyviolation` event
    //    (let the test timeout fail if Chromium does not emit it).
    const pageResult = await page.evaluate(
      () =>
        new Promise<{ ran: boolean; directive: string }>((resolve) => {
          (window as unknown as { __inlineScriptRan?: boolean }).__inlineScriptRan = false;
          const onViolation = (event: SecurityPolicyViolationEvent) => {
            if (!event.effectiveDirective.startsWith('script-src')) return;
            document.removeEventListener('securitypolicyviolation', onViolation);
            resolve({
              ran: Boolean(
                (window as unknown as { __inlineScriptRan?: boolean }).__inlineScriptRan,
              ),
              directive: event.effectiveDirective,
            });
          };
          document.addEventListener('securitypolicyviolation', onViolation);
          const script = document.createElement('script');
          script.textContent = 'window.__inlineScriptRan = true;';
          document.head.appendChild(script);
        }),
    );

    expect(pageResult.ran).toBe(false);
    expect(pageResult.directive).toMatch(/^script-src/);

    // 2. Service Worker negative control: prove that eval (`Function("")`) inside `/sw.js` is
    //    blocked by the worker's CSP AND captured by our initialization-time worker diagnostics.
    //    Schedule inside `setTimeout` so execution runs on the worker's own event loop (direct
    //    CDP `Runtime.evaluate` frames intentionally bypass CSP in Chromium DevTools).
    const swReadyPromise =
      context.serviceWorkers().length > 0
        ? Promise.resolve(context.serviceWorkers()[0]!)
        : context.waitForEvent('serviceworker');
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
    });
    const worker = await swReadyPromise;
    await expect.poll(() => workerDiag.attachedUrls).toContain(`${publicUrl}/sw.js`);
    expect(workerDiag.violations).toEqual([]);
    expect(workerDiag.cspIssues).toEqual([]);

    const evalBlocked = await worker.evaluate(
      () =>
        new Promise<{ blocked: boolean; errorName: string | null }>((resolve) => {
          setTimeout(() => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-implied-eval -- intentional CSP eval negative control
              const fn = new Function('return 1') as () => unknown;
              fn();
              resolve({ blocked: false, errorName: null });
            } catch (error) {
              resolve({
                blocked: true,
                errorName: error instanceof Error ? error.name : String(error),
              });
            }
          }, 0);
        }),
    );
    expect(evalBlocked).toEqual({ blocked: true, errorName: 'EvalError' });

    await expect
      .poll(() => workerDiag.violations.length > 0 || workerDiag.cspIssues.length > 0)
      .toBe(true);
    const detectedDirectives = [
      ...workerDiag.violations.map((v) => v.effectiveDirective),
      ...workerDiag.cspIssues.map((i) => i.violatedDirective),
    ];
    expect(detectedDirectives.some((d) => d.startsWith('script-src'))).toBe(true);
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});
