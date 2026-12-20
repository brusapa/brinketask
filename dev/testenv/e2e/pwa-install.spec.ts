import { chromium, expect, test } from '@playwright/test';
import { ClockHarness } from './clock-harness.js';

test('installs and launches the app with its push worker', async () => {
  const harness = await ClockHarness.start('2026-06-15T10:00:00Z');
  try {
    const context = await chromium.launchPersistentContext('', { channel: 'chromium' });
    try {
      const page = await context.newPage();
      await page.goto(harness.info.publicUrl);
      const href = await page
        .locator('link[rel="manifest"]')
        .evaluate((link: HTMLLinkElement) => link.href);
      const response = await page.request.get(href);
      expect(response.ok()).toBe(true);
      expect(response.headers()['content-type']).toContain('application/manifest+json');
      expect(response.headers()['cache-control']).toBe('no-cache');
      const manifest = (await response.json()) as { icons: { src: string; type: string }[] };
      for (const icon of manifest.icons) {
        const asset = await page.request.get(new URL(icon.src, href).href);
        expect(asset.ok()).toBe(true);
        expect(asset.headers()['content-type']).toContain(icon.type);
      }
      await expect
        .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
        .toBe(new URL('/sw.js', href).href);
      const session = await page.context().newCDPSession(page);
      expect((await session.send('Page.getAppManifest')).errors).toEqual([]);
      expect((await session.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
      const manifestId = new URL('/', href).href;
      await session.send('PWA.install', { manifestId });
      await session.send('PWA.changeAppUserSettings', { manifestId, displayMode: 'standalone' });
      const [standalone] = await Promise.all([
        context.waitForEvent('page'),
        session.send('PWA.launch', { manifestId }),
      ]);
      await expect(standalone.getByRole('link', { name: 'Sign in' })).toBeVisible();
      expect(
        await standalone.evaluate(() => matchMedia('(display-mode: standalone)').matches),
      ).toBe(true);
      // Deliver a synthetic notification click to the real worker with the regular tab in front.
      await page.bringToFront();
      const worker = context.serviceWorkers()[0]!;
      await worker.evaluate(async () => {
        let work: Promise<void> | undefined;
        dispatchEvent(
          Object.assign(new Event('notificationclick'), {
            action: '',
            notification: { data: { url: '/?opened=reminder' }, close() {} },
            waitUntil(promise: Promise<void>) {
              work = promise;
            },
          }),
        );
        await work;
      });
      await expect(standalone).toHaveURL(new URL('/?opened=reminder', href).href);
      await expect(page).toHaveURL(manifestId);
      await expect(standalone.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await standalone.screenshot({ path: test.info().outputPath('standalone.png') });
      await session.send('PWA.uninstall', { manifestId });
    } finally {
      await context.close();
    }
  } finally {
    await harness.stop();
  }
});
