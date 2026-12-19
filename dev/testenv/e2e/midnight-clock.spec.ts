// Fixed-clock Playwright E2E spec exercising the existing server clock test hook
// (`createApp({ nowInstant })`) in `apps/server/src/test/e2e-clock-server.ts` alongside
// Playwright's `page.clock` API, throwaway PostgreSQL 18, FakeIdp, and FakePushServer.
// Covers:
//   1. Smart lists rolling across midnight in a fixed profile time zone (`Europe/Madrid`,
//      2026-06-15 23:55 -> 2026-06-16 00:05).
//   2. Real encrypted RFC 8291 Web Push test notification, scheduled reminder delivery, and
//      Notification Report metrics in Settings.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, test, type Page } from '@playwright/test';
import { apiGetJson, apiPostJson, newUuidV7 } from './helpers.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

interface ReadyMessage {
  ready: true;
  port: number;
  publicUrl: string;
  idpIssuer: string;
  now: string;
  fakeDevice: {
    endpoint: string;
    p256dh: string;
    auth: string;
  };
}

interface CommandResponse {
  id: number;
  ok: boolean;
  error?: string;
  now?: string;
  callbackUrl?: string;
  summary?: Record<string, unknown>;
  payloads?: { path: string; payload: Record<string, unknown> }[];
}

class ClockHarness {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending: Map<
    number,
    { resolve: (res: CommandResponse) => void; reject: (err: Error) => void }
  >;
  private nextId = 1;
  readonly info: ReadyMessage;

  private constructor(
    child: ChildProcessWithoutNullStreams,
    info: ReadyMessage,
    pending: Map<number, { resolve: (res: CommandResponse) => void; reject: (err: Error) => void }>,
  ) {
    this.child = child;
    this.info = info;
    this.pending = pending;
  }

  static async start(initialNow: string): Promise<ClockHarness> {
    const child = spawn(
      'pnpm',
      [
        '--filter',
        '@brinketask/server',
        'exec',
        'tsx',
        '--import',
        './src/ensure-temporal.ts',
        '--conditions=@brinketask/source',
        'src/test/e2e-clock-server.ts',
      ],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, E2E_INITIAL_NOW: initialNow },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    const stderrChunks: string[] = [];
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const pending = new Map<
      number,
      { resolve: (res: CommandResponse) => void; reject: (err: Error) => void }
    >();

    const ready = await new Promise<ReadyMessage>((resolveReady, rejectReady) => {
      const onExit = (code: number | null) => {
        rejectReady(
          new Error(
            `e2e-clock-server exited before ready (code=${code}): ${stderrChunks.join('')}`,
          ),
        );
      };
      child.once('exit', onExit);
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line) as ReadyMessage | CommandResponse;
        if ('ready' in msg && msg.ready) {
          child.off('exit', onExit);
          resolveReady(msg);
          return;
        }
        const cmdRes = msg as CommandResponse;
        const waiter = pending.get(cmdRes.id);
        if (waiter) {
          pending.delete(cmdRes.id);
          if (cmdRes.ok) waiter.resolve(cmdRes);
          else waiter.reject(new Error(cmdRes.error ?? 'clock harness command failed'));
        }
      });
    });

    return new ClockHarness(child, ready, pending);
  }

  private send(payload: Record<string, unknown>): Promise<CommandResponse> {
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  async setNow(iso: string): Promise<void> {
    await this.send({ cmd: 'setNow', iso });
  }

  async authorize(url: string, role: 'alice' | 'bob'): Promise<string> {
    const res = await this.send({ cmd: 'authorize', url, role });
    if (!res.callbackUrl) throw new Error('missing callbackUrl from harness');
    return res.callbackUrl;
  }

  async runSchedulerTick(): Promise<void> {
    await this.send({ cmd: 'runSchedulerTick' });
  }

  async getPushPayloads(): Promise<{ path: string; payload: Record<string, unknown> }[]> {
    const res = await this.send({ cmd: 'getPushPayloads' });
    return res.payloads ?? [];
  }

  async resetPush(): Promise<void> {
    await this.send({ cmd: 'resetPush' });
  }

  async stop(): Promise<void> {
    this.child.stdin.end();
    await new Promise<void>((done) => {
      const killTimer = setTimeout(() => {
        this.child.kill('SIGTERM');
      }, 5000);
      this.child.once('exit', () => {
        clearTimeout(killTimer);
        done();
      });
    });
  }
}

async function signInViaFakeOidc(
  page: Page,
  harness: ClockHarness,
  role: 'alice' | 'bob',
): Promise<number> {
  const { publicUrl } = harness.info;
  // Start real /auth/login (stores the browser-bound __Host- state cookie in the context jar),
  // complete the FakeIdp authorization step, then navigate the browser to /auth/callback.
  const loginRes = await page.request.get(`${publicUrl}/auth/login`, { maxRedirects: 0 });
  expect(loginRes.status()).toBe(302);
  const authUrl = loginRes.headers()['location'];
  if (!authUrl) throw new Error('missing Location header from /auth/login');
  const callbackUrl = await harness.authorize(authUrl, role);
  const callbackPromise = page.waitForResponse((res) =>
    res.url().startsWith(`${publicUrl}/auth/callback`),
  );
  await page.goto(callbackUrl);
  const callback = await callbackPromise;
  return callback.status();
}

test('fixed server clock hook: smart lists across midnight (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report', async ({
  browser,
}) => {
  // 2026-06-15 23:55:00+02:00 in Europe/Madrid = 2026-06-15T21:55:00Z.
  const beforeMidnightIso = '2026-06-15T21:55:00Z';
  const afterMidnightIso = '2026-06-15T22:05:00Z';
  const afterReminderIso = '2026-06-15T22:10:05Z';

  const harness = await ClockHarness.start(beforeMidnightIso);
  const { publicUrl, fakeDevice } = harness.info;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
    timezoneId: 'Europe/Madrid',
  });

  try {
    const page = await context.newPage();

    // Real OIDC Authorization Code + PKCE login against FakeIdp.
    expect(await signInViaFakeOidc(page, harness, 'alice')).toBe(302);
    await page.waitForURL(`${publicUrl}/`);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    // Install Playwright browser clock matching the server clock hook.
    await page.clock.install({ time: new Date(beforeMidnightIso) });
    await page.goto(publicUrl);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    // Seed tasks spanning today (all-day + 23:58 timed), tomorrow (+ dated subtask), +2d, and +7d.
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 15',
        dateKind: 'allday',
        dueDate: '2026-06-15',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight Timed 2358',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '23:58',
        timeZone: null,
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 16',
        dateKind: 'allday',
        dueDate: '2026-06-16',
      },
      201,
      publicUrl,
    );
    const parent = await apiPostJson<{ id: string }>(
      page,
      '/api/v1/tasks',
      { id: newUuidV7(), listId: inboxId, title: 'Midnight Parent' },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        parentId: parent.id,
        title: 'Midnight Subtask 16',
        dateKind: 'allday',
        dueDate: '2026-06-16',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 17',
        dateKind: 'allday',
        dueDate: '2026-06-17',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 22',
        dateKind: 'allday',
        dueDate: '2026-06-22',
      },
      201,
      publicUrl,
    );

    const overdueSection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Overdue', level: 2 }),
    });
    const todaySection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Today', level: 2 }),
    });

    // --- 1. At 23:55 Europe/Madrid (before midnight) ---
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(overdueSection.locator('ul li')).toHaveCount(0);
    await expect(todaySection.getByRole('button', { name: /Midnight AllDay 15/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /Midnight Timed 2358/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /Midnight AllDay 16/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: /Midnight AllDay 16/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Midnight Subtask 16/ })).toContainText(
      'Subtask of Midnight Parent',
    );
    await expect(page.getByRole('button', { name: /Midnight AllDay 17/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Next 7 Days', exact: true }).click();
    await expect(page.getByRole('heading', { name: /15\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /21\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Midnight AllDay 22/ })).toHaveCount(0);

    // --- 2. Advance BOTH server clock hook and browser clock by 10 minutes across midnight ---
    await harness.setNow(afterMidnightIso);
    await page.clock.setFixedTime(new Date(afterMidnightIso));
    await page.reload();

    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(overdueSection.getByRole('button', { name: /Midnight AllDay 15/ })).toBeVisible();
    await expect(overdueSection.getByRole('button', { name: /Midnight Timed 2358/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /Midnight AllDay 16/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /Midnight Subtask 16/ })).toContainText(
      'Subtask of Midnight Parent',
    );

    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: /Midnight AllDay 17/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Midnight AllDay 16/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Next 7 Days', exact: true }).click();
    await expect(page.getByRole('heading', { name: /16\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /22\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Midnight AllDay 22/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Midnight AllDay 15/ })).toHaveCount(0);

    // --- 3. Subscribed device, encrypted test notification, scheduled reminder & Report ---
    await apiPostJson(
      page,
      '/api/v1/push/subscriptions',
      {
        endpoint: fakeDevice.endpoint,
        keys: { p256dh: fakeDevice.p256dh, auth: fakeDevice.auth },
        deviceLabel: 'E2E Clock Browser',
      },
      201,
      publicUrl,
    );

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('E2E Clock Browser', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Send test notification', exact: true }).click();
    await expect(page.getByText('Attempted 1, accepted 1, failed 0, gone 0.')).toBeVisible();

    const testPayloads = await harness.getPushPayloads();
    expect(testPayloads).toHaveLength(1);
    expect(testPayloads[0]!.payload).toMatchObject({ title: 'BrinkeTask test notification' });

    // Create a task with a reminder at 00:10, advance clock to 00:10:05, run scheduler tick.
    await harness.resetPush();
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Push Reminder Task',
        dateKind: 'datetime',
        dueDate: '2026-06-16',
        dueTime: '00:10',
        timeZone: null,
        reminders: [{ id: newUuidV7(), kind: 'offset', offsetMinutes: 0 }],
      },
      201,
      publicUrl,
    );

    await harness.setNow(afterReminderIso);
    await page.clock.setFixedTime(new Date(afterReminderIso));
    await harness.runSchedulerTick();

    const reminderPayloads = await harness.getPushPayloads();
    expect(reminderPayloads).toHaveLength(1);
    expect(reminderPayloads[0]!.payload).toMatchObject({
      title: 'Push Reminder Task',
      token: expect.any(String),
    });

    // Open Notification Report in Settings and assert 100% <60 s SLA pass.
    await page.getByRole('button', { name: 'Report', exact: true }).click();
    await expect(page.getByText('Pass · 1 of 1 eligible (100%)')).toBeVisible();
  } finally {
    await context.close();
    await harness.stop();
  }
});
