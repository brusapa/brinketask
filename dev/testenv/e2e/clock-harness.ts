// Shared Playwright harness for `apps/server/src/test/e2e-clock-server.ts`, exercising the
// existing `createApp({ nowInstant })` and `ReminderScheduler({ now })` server clock test hooks
// against throwaway PostgreSQL 18, FakeIdp, and FakePushServer.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, type Page } from '@playwright/test';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

export interface ReadyMessage {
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

export class ClockHarness {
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

export async function signInViaFakeOidc(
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
