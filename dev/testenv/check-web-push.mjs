import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
const loopback = Object.values(networkInterfaces())
  .flat()
  .find((address) => address?.internal && address.family === 'IPv4').address;
const id = '0193b5a0-0000-7000-8000-000000000001',
  stamp = '2026-01-01T00:00:00Z';
const posts = [];
let deviceLabel = 'Travel laptop';
const server = http.createServer(async (req, res) => {
  const path = req.url;
  let value;
  if (path === '/api/v1/me')
    value = {
      id,
      email: null,
      displayName: 'Demo',
      timeZone: 'UTC',
      locale: 'en',
      weekStart: 1,
      dateFormat: 'dd/MM/yyyy',
      timeFormat24h: true,
      defaultAlldayReminderTime: '06:00',
      theme: 'system',
      version: 1,
    };
  if (path === '/api/v1/lists')
    value = {
      lists: [
        {
          id,
          name: 'Inbox',
          kind: 'inbox',
          folderId: null,
          color: null,
          sortKey: 'a0',
          version: 1,
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
    };
  if (path.endsWith('/config')) value = { configured: true, publicKey: 'demo' };
  if (path.endsWith('/subscriptions'))
    value = {
      subscriptions: [
        {
          id,
          deviceLabel,
          platform: 'webpush',
          userAgent: 'Demo',
          createdAt: stamp,
          lastSuccessAt: null,
          failureCount: 0,
        },
      ],
    };
  if (path.endsWith('/notification-actions')) {
    let s = '';
    for await (const chunk of req) s += chunk;
    posts.push([req.method, JSON.parse(s), req.headers.cookie]);
    value = { status: 'handled', action: 'complete', taskId: id };
  }
  if (value) {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(value));
  }
  try {
    const name = path === '/settings' ? '/index.html' : path;
    if (!/^\/(index\.html|sw\.js|favicon\.svg|assets\/[\w.-]+)$/.test(name)) throw Error();
    res.setHeader(
      'content-type',
      name.endsWith('.js')
        ? 'application/javascript'
        : name.endsWith('.css')
          ? 'text/css'
          : 'text/html',
    );
    res.end(await fs.readFile('apps/web/dist' + name));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
(async () => {
  let browser;
  try {
    await new Promise((r) => server.listen(0, loopback, r));
    const origin = 'http://' + loopback + ':' + server.address().port;
    browser = await chromium.launch({ channel: 'chromium' });
    const context = await browser.newContext({
      permissions: ['notifications'],
      colorScheme: 'light',
      viewport: { width: 1280, height: 800 },
    });
    await context.grantPermissions(['notifications'], { origin });
    await context.addCookies([{ name: 'synthetic', value: 'demo', url: origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const cdp = await context.newCDPSession(page);
    let registrationId;
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => {
      registrationId = e.registrations[0]?.registrationId ?? registrationId;
    });
    const errors = [];
    cdp.on('ServiceWorker.workerErrorReported', (e) => errors.push(e.errorMessage.errorMessage));
    await cdp.send('ServiceWorker.enable');
    await page.goto(origin + '/settings');
    await page.getByText('Travel laptop', { exact: true }).waitFor();
    await page.waitForFunction(
      () => navigator.serviceWorker.controller?.scriptURL === globalThis.location.origin + '/sw.js',
    );
    const worker = context.serviceWorkers()[0];
    assert.equal(worker.url(), origin + '/sw.js');
    const names = ['complete', 'snooze_10m', 'snooze_1h', 'snooze_tomorrow'];
    const payload = {
      title: 'Review draft',
      body: 'Task reminder',
      tag: 'demo',
      taskId: id,
      token: 'synthetic',
      url: '/tasks/' + id,
      actions: names.map((action) => ({ action, title: action })),
      compactActions: names.slice(0, 2),
    };
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin,
      registrationId,
      data: JSON.stringify(payload),
    });
    const shown = await worker.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        const [n] = await globalThis.registration.getNotifications();
        if (n) {
          const click = new globalThis.NotificationEvent('notificationclick', {
            action: 'complete',
            notification: n,
          });
          // Script-created events lack a browser-managed lifetime. Await the handler's promise explicitly.
          let work;
          Object.defineProperty(click, 'waitUntil', {
            value: (promise) => {
              work = promise;
            },
          });
          globalThis.dispatchEvent(click);
          if (!work) throw Error('Missing notificationclick lifetime');
          await work;
          return [n.title, n.actions.map((a) => a.action), globalThis.Notification.maxActions];
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw Error('Missing notification');
    });
    assert.equal(shown[0], payload.title);
    assert.deepEqual(shown[1], names.slice(0, shown[2] < 4 ? Math.min(shown[2], 2) : 4));
    assert(shown[1].includes('complete'));
    await page.waitForFunction(
      async () => !(await (await navigator.serviceWorker.ready).getNotifications()).length,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(posts, [['POST', { token: 'synthetic', action: 'complete' }, undefined]]);
    await page.getByLabel('Device name').fill('Desk browser');
    await page.getByLabel('Device name').blur();
    await page.screenshot({
      animations: 'disabled',
      path: 'design/shots/impl/settings-desktop.png',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      animations: 'disabled',
      path: 'design/shots/impl/settings-mobile.png',
    });
    deviceLabel = 'D'.repeat(120);
    await page.reload();
    const remove = page.getByRole('button', { name: 'Remove ' + deviceLabel });
    await remove.waitFor();
    assert.equal(await remove.textContent(), 'Remove');
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    );
    console.log(
      'PASS root worker registered, compact actions displayed, one cookie-free Complete POST, desktop and mobile captures, no overflow with a 120-character device name at 390 px.',
    );
  } finally {
    await browser?.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
