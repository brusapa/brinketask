// Standalone verification script for E2E credential/artifact hygiene and session revocation.
// Needs no Podman pod: runs Playwright against a local loopback stub server with synthetic
// secrets and verifies:
//   1. Negative control: with `trace: 'retain-on-failure'`, importing a synthetic session cookie
//      via `context.addCookies()` and visiting a synthetic `/lc/<code>` URL leaks both values
//      verbatim into retained trace archives, and our recursive ZIP scanner catches them.
//   2. Live-flow forced failure under the real `dev/testenv/e2e/playwright.config.ts` and
//      `helpers.ts` (`loginAsAlice` + `trace`/`screenshot`/`video: 'off'`): fails as expected,
//      retains zero `.zip`/screenshot/video artifacts, and leaks neither the synthetic cookie
//      nor the one-time login URL in any retained file or output.
//   3. Runtime fail-closed guards: forcing `--trace on` causes `aliceSessionCookie` to reject
//      before acquiring or importing a cookie; `assertArtifactCaptureDisabled` and `loginAsAlice`
//      (`recordVideo`) reject unsafe capture settings.
//   4. Worker teardown revocation: `revokeSessionCookie` calls `POST /auth/logout` with `Origin`
//      and `Cookie`, verifies `GET /api/v1/me` returns 401, and raises sanitized errors (never
//      containing the cookie value) on non-204 logout, still-active `/api/v1/me`, or network error.
//   5. Login-spec forced failure right after `/auth/callback`: when a header assertion fails
//      before `sessionCookie` is assigned, `revokeContextSessionCookie` fetches the cookie from
//      the browser context in `finally` (before closing it), signs out, and leaves the original
//      cookie returning HTTP 401 with zero retained artifacts or secret leaks.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const e2eDir = import.meta.dirname;
const repoRoot = resolve(e2eDir, '../../..');
const playwrightBin = resolve(repoRoot, 'node_modules/.bin/playwright');

/**
 * Extracts entries from a ZIP archive via its Central Directory (handling streaming ZIPs with
 * data descriptors where local header sizes are zero, as produced by Playwright's trace archiver).
 */
function extractZipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let offset = buf.length - 22; offset >= minOffset; offset--) {
    if (buf.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: missing End of Central Directory record');
  }

  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupt Central Directory header');
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: corrupt local file header for ${name}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      data = raw;
    } else if (method === 8) {
      data = inflateRawSync(raw);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    entries.push({ name, data });
  }
  return entries;
}

function collectFiles(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

/**
 * Recursively scans an output directory (including decompressing all `.zip` entries) for any of
 * the supplied secret needles (in plaintext, URL-encoded, and Base64 forms).
 */
function scanArtifactsDir(dir, namedSecrets) {
  const needles = [];
  for (const { label, value } of namedSecrets) {
    needles.push({ label, form: 'plaintext', text: value });
    const urlEncoded = encodeURIComponent(value);
    if (urlEncoded !== value) {
      needles.push({ label, form: 'urlencoded', text: urlEncoded });
    }
    needles.push({ label, form: 'base64', text: Buffer.from(value, 'utf8').toString('base64') });
  }

  const files = collectFiles(dir);
  const hits = [];
  const forbiddenArtifactFiles = [];

  for (const file of files) {
    const rel = relative(dir, file);
    const ext = extname(file).toLowerCase();
    if (['.zip', '.png', '.jpg', '.jpeg', '.webp', '.webm', '.mp4'].includes(ext)) {
      forbiddenArtifactFiles.push(rel);
    }
    const raw = readFileSync(file);
    if (ext === '.zip') {
      for (const entry of extractZipEntries(raw)) {
        const text = entry.data.toString('utf8');
        for (const needle of needles) {
          if (text.includes(needle.text)) {
            hits.push({
              location: `${rel}!${entry.name}`,
              inZip: true,
              entryName: entry.name,
              label: needle.label,
              form: needle.form,
            });
          }
        }
      }
    } else {
      const text = raw.toString('utf8');
      for (const needle of needles) {
        if (text.includes(needle.text)) {
          hits.push({
            location: rel,
            inZip: false,
            entryName: null,
            label: needle.label,
            form: needle.form,
          });
        }
      }
    }
  }

  return { files: files.map((f) => relative(dir, f)), forbiddenArtifactFiles, hits };
}

async function runPlaywright(configPath, extraArgs = [], extraEnv = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(playwrightBin, ['test', '--config', configPath, ...extraArgs], {
      cwd: repoRoot,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      resolvePromise({ status: code ?? 1, stdout, stderr });
    });
  });
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Artifact hygiene check failed: ${message}`);
  }
}

async function startStubServer(
  syntheticCookieValue,
  syntheticLoginToken,
  syntheticCallbackCookieValue,
) {
  const activeSessions = new Set([syntheticCookieValue]);
  let callbackCalls = 0;
  let logoutCalls = 0;
  let lastLogoutOrigin = null;
  let forceLogoutStatus = null;
  let skipRevocationOnLogout = false;

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = reqUrl.pathname;

    if (path === '/auth/callback' && req.method === 'GET') {
      callbackCalls += 1;
      activeSessions.add(syntheticCallbackCookieValue);
      // Intentionally return SameSite=Strict so a login-spec header assertion fails right after
      // the callback, before the test body assigns `sessionCookie`.
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `__Host-brinketask-session=${syntheticCallbackCookieValue}; HttpOnly; Secure; SameSite=Strict; Path=/`,
      });
      res.end();
      return;
    }

    if (path === `/lc/${syntheticLoginToken}` && req.method === 'GET') {
      res.writeHead(302, {
        Location: `/login/alternative/code?code=${encodeURIComponent(syntheticLoginToken)}`,
      });
      res.end();
      return;
    }

    if (path === '/login/alternative/code' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><body><h1>Login code</h1><script>
          const code = new URLSearchParams(location.search).get('code');
          fetch('/api/one-time-access-token/' + encodeURIComponent(code), { method: 'POST' });
        </script></body></html>`,
      );
      return;
    }

    if (path === `/api/one-time-access-token/${syntheticLoginToken}` && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (path === '/auth/logout' && req.method === 'POST') {
      logoutCalls += 1;
      lastLogoutOrigin = req.headers.origin ?? null;
      if (forceLogoutStatus !== null) {
        res.writeHead(forceLogoutStatus);
        res.end();
        return;
      }
      const cookieHeader = req.headers.cookie ?? '';
      const expectedOrigin = `http://localhost:${server.address().port}`;
      if (lastLogoutOrigin !== expectedOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_origin' }));
        return;
      }
      if (!skipRevocationOnLogout) {
        for (const pair of cookieHeader.split(';')) {
          const [name, ...rest] = pair.trim().split('=');
          if (name === '__Host-brinketask-session') {
            activeSessions.delete(rest.join('='));
          }
        }
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (path === '/api/v1/me' && req.method === 'GET') {
      const cookieHeader = req.headers.cookie ?? '';
      let token = null;
      for (const pair of cookieHeader.split(';')) {
        const [name, ...rest] = pair.trim().split('=');
        if (name === '__Host-brinketask-session') token = rest.join('=');
      }
      if (token && activeSessions.has(token)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'synthetic-alice', displayName: 'Alice Test' }));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      return;
    }

    if (path === '/__control' && req.method === 'POST') {
      const mode = reqUrl.searchParams.get('mode');
      if (mode === 'reset') {
        activeSessions.clear();
        activeSessions.add(syntheticCookieValue);
        forceLogoutStatus = null;
        skipRevocationOnLogout = false;
      } else if (mode === 'logout-500') {
        forceLogoutStatus = 500;
      } else if (mode === 'logout-no-revoke') {
        forceLogoutStatus = null;
        skipRevocationOnLogout = true;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ logoutCalls, lastLogoutOrigin }));
      return;
    }

    if (path === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><body><h1>Inbox</h1><a href="/auth/callback">Sign in</a></body></html>',
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    origin: `http://localhost:${port}`,
    apiUrl: `http://127.0.0.1:${port}`,
    getStats: () => ({ callbackCalls, logoutCalls, lastLogoutOrigin }),
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function isZipTraceOrNetworkHit(hit) {
  return (
    hit.inZip &&
    typeof hit.entryName === 'string' &&
    (hit.entryName.endsWith('.trace') || hit.entryName.endsWith('.network'))
  );
}

async function main() {
  const syntheticCookieValue = `bt-synthetic-session-${randomUUID()}`;
  const syntheticLoginToken = `bt-synthetic-lc-${randomUUID()}`;
  const syntheticCallbackCookieValue = `bt-synthetic-callback-${randomUUID()}`;
  const tempRoot = mkdtempSync(join(tmpdir(), 'brinketask-e2e-hygiene-'));
  chmodSync(tempRoot, 0o700);
  // Match the repository root's `"type": "module"` and node_modules resolution so Playwright loads
  // temp configs/specs as ESM against the workspace's `@playwright/test`.
  writeFileSync(join(tempRoot, 'package.json'), '{"type":"module"}\n');
  symlinkSync(resolve(repoRoot, 'node_modules'), join(tempRoot, 'node_modules'));

  const stub = await startStubServer(
    syntheticCookieValue,
    syntheticLoginToken,
    syntheticCallbackCookieValue,
  );
  const helpersPath = resolve(e2eDir, 'helpers.ts');
  const realConfigPath = resolve(e2eDir, 'playwright.config.ts');

  const syntheticLoginUrl = `${stub.origin}/lc/${syntheticLoginToken}`;
  const namedSecrets = [
    { label: 'synthetic session cookie', value: syntheticCookieValue },
    { label: 'synthetic callback session cookie', value: syntheticCallbackCookieValue },
    { label: 'synthetic one-time login token', value: syntheticLoginToken },
    { label: 'synthetic one-time login URL', value: syntheticLoginUrl },
  ];

  try {
    // --- 1. Negative control: prove tracing DOES leak the cookie & one-time URL, and our
    //        recursive ZIP scanner catches both verbatim.
    const negDir = join(tempRoot, 'neg');
    const negOut = join(tempRoot, 'neg-out');
    const negConfig = join(tempRoot, 'neg.config.ts');
    writeFileSync(
      negConfig,
      `import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: ${JSON.stringify(negDir)},
  outputDir: ${JSON.stringify(negOut)},
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], headless: true, trace: 'retain-on-failure' },
});
`,
    );
    mkdirSyncIfNeeded(negDir);
    writeFileSync(
      join(negDir, 'leak-negative-control.spec.ts'),
      `import { expect, test } from '@playwright/test';
test('negative control: traced context records imported cookie and one-time URL', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: ${JSON.stringify(stub.origin)} });
  try {
    await context.addCookies([{
      name: '__Host-brinketask-session',
      value: process.env.BT_SYNTHETIC_COOKIE!,
      domain: 'localhost',
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    }]);
    const page = await context.newPage();
    await page.goto(process.env.BT_SYNTHETIC_LOGIN_URL!);
    await page.goto(${JSON.stringify(stub.origin)});
    expect(false, 'forced negative-control failure').toBe(true);
  } finally {
    await context.close();
  }
});
`,
    );

    const negRun = await runPlaywright(negConfig, [], {
      BT_SYNTHETIC_COOKIE: syntheticCookieValue,
      BT_SYNTHETIC_LOGIN_URL: syntheticLoginUrl,
    });
    const negOutput = `${negRun.stdout}\n${negRun.stderr}`;
    assert(negRun.status !== 0, 'negative control test unexpectedly passed');
    assert(
      negOutput.includes('forced negative-control failure'),
      `negative control did not execute forced assertion:\n${negOutput}`,
    );
    const negScan = scanArtifactsDir(negOut, namedSecrets);
    assert(
      negScan.forbiddenArtifactFiles.some((f) => f.endsWith('.zip')),
      `negative control did not produce a trace .zip (files: ${negScan.files.join(', ')})`,
    );
    const negTraceHits = negScan.hits.filter(isZipTraceOrNetworkHit);
    assert(
      negTraceHits.some((h) => h.label === 'synthetic session cookie'),
      `negative control scanner failed to detect synthetic session cookie in trace/network ZIP records (hits: ${JSON.stringify(negScan.hits)})`,
    );
    assert(
      negTraceHits.some((h) => h.label === 'synthetic one-time login token'),
      `negative control scanner failed to detect synthetic one-time login token in trace/network ZIP records (hits: ${JSON.stringify(negScan.hits)})`,
    );
    console.log(
      'PASS  negative control: scanner detected cookie & one-time URL in ZIP trace/network records',
    );

    // --- 2. Positive check: real playwright.config.ts + helpers.ts forced failures retain zero
    //        traces/screenshots/video and zero occurrences of synthetic cookie or login URL.
    const posDir = join(tempRoot, 'pos');
    const posOut = join(tempRoot, 'pos-out');
    const posConfig = join(tempRoot, 'pos.config.ts');
    writeFileSync(
      posConfig,
      `import realConfig from ${JSON.stringify(realConfigPath)};
export default {
  ...realConfig,
  testDir: ${JSON.stringify(posDir)},
  outputDir: ${JSON.stringify(posOut)},
};
`,
    );
    mkdirSyncIfNeeded(posDir);
    writeFileSync(
      join(posDir, 'forced-failure-hygiene.spec.ts'),
      `import { expect } from '@playwright/test';
import { SESSION_COOKIE, loginAsAlice, test } from ${JSON.stringify(helpersPath)};

test('forced failure after loginAsAlice leaves zero cookie leaks or media artifacts', async ({ browser }) => {
  const syntheticCookie = {
    name: SESSION_COOKIE,
    value: process.env.BT_SYNTHETIC_COOKIE!,
    domain: 'localhost',
    path: '/',
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax' as const,
  };
  const { context, page } = await loginAsAlice(browser, syntheticCookie, {
    baseURL: ${JSON.stringify(stub.origin)},
  });
  try {
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    expect(false, 'forced live-flow failure').toBe(true);
  } finally {
    await context.close();
  }
});

test('forced failure during one-time login leaves zero login URL leaks or media artifacts', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: ${JSON.stringify(stub.origin)} });
  try {
    const page = await context.newPage();
    await page.goto(process.env.BT_SYNTHETIC_LOGIN_URL!);
    await page.goto('about:blank');
    expect(false, 'forced login-flow failure').toBe(true);
  } finally {
    await context.close();
  }
});
`,
    );

    const posRun = await runPlaywright(posConfig, [], {
      BT_SYNTHETIC_COOKIE: syntheticCookieValue,
      BT_SYNTHETIC_LOGIN_URL: syntheticLoginUrl,
    });
    assert(posRun.status !== 0, 'forced-failure hygiene spec unexpectedly passed');
    const posOutput = `${posRun.stdout}\n${posRun.stderr}`;
    assert(
      posOutput.includes('forced live-flow failure') &&
        posOutput.includes('forced login-flow failure') &&
        posOutput.includes('2 failed'),
      `forced-failure hygiene spec did not execute both forced assertions:\n${posOutput}`,
    );
    for (const secret of namedSecrets) {
      assert(!posOutput.includes(secret.value), `Playwright output leaked ${secret.label}`);
    }
    const posScan = scanArtifactsDir(posOut, namedSecrets);
    assert(
      posScan.forbiddenArtifactFiles.length === 0,
      `forced failure retained forbidden artifact files: ${posScan.forbiddenArtifactFiles.join(', ')}`,
    );
    assert(
      posScan.hits.length === 0,
      `forced failure leaked secrets into retained artifacts: ${JSON.stringify(posScan.hits)}`,
    );
    console.log(
      'PASS  forced failure under real playwright.config.ts: 0 trace/media files, 0 cookie or one-time URL leaks',
    );

    // --- 3. Runtime fail-closed guard when --trace on is forced via CLI
    const guardDir = join(tempRoot, 'guard');
    const guardOut = join(tempRoot, 'guard-out');
    const guardConfig = join(tempRoot, 'guard.config.ts');
    writeFileSync(
      guardConfig,
      `import realConfig from ${JSON.stringify(realConfigPath)};
export default {
  ...realConfig,
  testDir: ${JSON.stringify(guardDir)},
  outputDir: ${JSON.stringify(guardOut)},
};
`,
    );
    mkdirSyncIfNeeded(guardDir);
    writeFileSync(
      join(guardDir, 'guard-cli-trace.spec.ts'),
      `import { test } from ${JSON.stringify(helpersPath)};

test('aliceSessionCookie refuses to run when tracing is forced on', async ({ aliceSessionCookie }) => {
  void aliceSessionCookie;
});
`,
    );

    const guardRun = await runPlaywright(guardConfig, ['--trace', 'on']);
    assert(guardRun.status !== 0, 'aliceSessionCookie guard did not reject --trace on');
    const guardCombined = `${guardRun.stdout}\n${guardRun.stderr}`;
    assert(
      guardCombined.includes(
        'Refusing to import __Host-brinketask-session while Playwright artifact capture is enabled (trace)',
      ),
      `aliceSessionCookie guard failed with unexpected error:\n${guardCombined}`,
    );
    console.log('PASS  runtime guard: aliceSessionCookie fails closed when --trace on is forced');

    // --- 4. Unit checks for assertArtifactCaptureDisabled, loginAsAlice recordVideo guard, and
    //        revokeSessionCookie (success + sanitized failure negative controls).
    const unitDir = join(tempRoot, 'unit');
    const unitOut = join(tempRoot, 'unit-out');
    const unitConfig = join(tempRoot, 'unit.config.ts');
    writeFileSync(
      unitConfig,
      `import realConfig from ${JSON.stringify(realConfigPath)};
export default {
  ...realConfig,
  testDir: ${JSON.stringify(unitDir)},
  outputDir: ${JSON.stringify(unitOut)},
};
`,
    );
    mkdirSyncIfNeeded(unitDir);
    writeFileSync(
      join(unitDir, 'helpers-guards-and-logout.spec.ts'),
      `import { expect } from '@playwright/test';
import {
  SESSION_COOKIE,
  assertArtifactCaptureDisabled,
  loginAsAlice,
  revokeSessionCookie,
  test,
} from ${JSON.stringify(helpersPath)};

const stubOrigin = ${JSON.stringify(stub.origin)};
const stubApiUrl = ${JSON.stringify(stub.apiUrl)};
const syntheticCookie = {
  name: SESSION_COOKIE,
  value: ${JSON.stringify(syntheticCookieValue)},
  domain: 'localhost',
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const,
};

test('assertArtifactCaptureDisabled, recordVideo guard, and revokeSessionCookie', async ({ browser }) => {
  // All-off passes (string and object forms).
  assertArtifactCaptureDisabled({ trace: 'off', screenshot: 'off', video: 'off' });
  assertArtifactCaptureDisabled({
    trace: { mode: 'off' },
    screenshot: { mode: 'off' },
    video: { mode: 'off' },
  });

  // Any enabled capture mode throws.
  expect(() =>
    assertArtifactCaptureDisabled({ trace: 'retain-on-failure', screenshot: 'off', video: 'off' }),
  ).toThrow(/\\(trace\\)/);
  expect(() =>
    assertArtifactCaptureDisabled({
      trace: { mode: 'on' },
      screenshot: 'only-on-failure',
      video: { mode: 'retain-on-failure' },
    }),
  ).toThrow(/\\(trace, screenshot, video\\)/);

  // loginAsAlice refuses recordVideo option.
  await expect(
    loginAsAlice(browser, syntheticCookie, {
      baseURL: stubOrigin,
      recordVideo: { dir: ${JSON.stringify(unitOut)} },
    }),
  ).rejects.toThrow(/recordVideo/);

  // Before logout, synthetic cookie is accepted by GET /api/v1/me.
  const before = await fetch(\`\${stubApiUrl}/api/v1/me\`, {
    headers: { Cookie: \`\${syntheticCookie.name}=\${syntheticCookie.value}\` },
  });
  expect(before.status).toBe(200);

  // revokeSessionCookie signs out (POST /auth/logout -> 204) and verifies GET /api/v1/me -> 401.
  await revokeSessionCookie(syntheticCookie, { apiUrl: stubApiUrl, origin: stubOrigin });
  const after = await fetch(\`\${stubApiUrl}/api/v1/me\`, {
    headers: { Cookie: \`\${syntheticCookie.name}=\${syntheticCookie.value}\` },
  });
  expect(after.status).toBe(401);

  // Negative control 1: non-204 logout throws sanitized error without cookie value.
  await fetch(\`\${stubApiUrl}/__control?mode=reset\`, { method: 'POST' });
  await fetch(\`\${stubApiUrl}/__control?mode=logout-500\`, { method: 'POST' });
  let err500: unknown;
  try {
    await revokeSessionCookie(syntheticCookie, { apiUrl: stubApiUrl, origin: stubOrigin });
  } catch (err) {
    err500 = err;
  }
  expect(err500).toBeInstanceOf(Error);
  expect((err500 as Error).message).toContain('HTTP 500');
  expect((err500 as Error).message).not.toContain(syntheticCookie.value);

  // Negative control 2: logout 204 that fails to revoke session throws sanitized error.
  await fetch(\`\${stubApiUrl}/__control?mode=reset\`, { method: 'POST' });
  await fetch(\`\${stubApiUrl}/__control?mode=logout-no-revoke\`, { method: 'POST' });
  let errStillActive: unknown;
  try {
    await revokeSessionCookie(syntheticCookie, { apiUrl: stubApiUrl, origin: stubOrigin });
  } catch (err) {
    errStillActive = err;
  }
  expect(errStillActive).toBeInstanceOf(Error);
  expect((errStillActive as Error).message).toContain('expected 401');
  expect((errStillActive as Error).message).not.toContain(syntheticCookie.value);

  // Negative control 3: unreachable server throws sanitized error without cookie value.
  let errNet: unknown;
  try {
    await revokeSessionCookie(syntheticCookie, {
      apiUrl: 'http://127.0.0.1:1',
      origin: stubOrigin,
    });
  } catch (err) {
    errNet = err;
  }
  expect(errNet).toBeInstanceOf(Error);
  expect((errNet as Error).message).toContain('POST /auth/logout failed');
  expect((errNet as Error).message).not.toContain(syntheticCookie.value);
});
`,
    );

    const unitRun = await runPlaywright(unitConfig);
    assert(
      unitRun.status === 0,
      `helpers guard & logout verification failed:\n${unitRun.stdout}\n${unitRun.stderr}`,
    );
    const statsAfterUnit = stub.getStats();
    assert(
      statsAfterUnit.logoutCalls >= 3,
      `expected >= 3 logout requests, got ${statsAfterUnit.logoutCalls}`,
    );
    assert(
      statsAfterUnit.lastLogoutOrigin === stub.origin,
      `expected logout Origin ${stub.origin}, got ${statsAfterUnit.lastLogoutOrigin}`,
    );
    console.log(
      'PASS  assertArtifactCaptureDisabled, recordVideo guard, and revokeSessionCookie (with negative controls)',
    );

    // --- 5. Login-spec forced assertion failure immediately after /auth/callback: verifies that
    //        revokeContextSessionCookie fetches the session cookie from the browser context in
    //        `finally` (when `sessionCookie` was not yet assigned), revokes it before closing the
    //        context, and leaves the original cookie returning 401 afterward.
    const resetRes = await fetch(`${stub.apiUrl}/__control?mode=reset`, { method: 'POST' });
    assert(resetRes.status === 200, `failed to reset stub server: HTTP ${resetRes.status}`);

    const loginFailDir = join(tempRoot, 'login-fail');
    const loginFailOut = join(tempRoot, 'login-fail-out');
    const loginFailConfig = join(tempRoot, 'login-fail.config.ts');
    writeFileSync(
      loginFailConfig,
      `import realConfig from ${JSON.stringify(realConfigPath)};
export default {
  ...realConfig,
  testDir: ${JSON.stringify(loginFailDir)},
  outputDir: ${JSON.stringify(loginFailOut)},
};
`,
    );
    mkdirSyncIfNeeded(loginFailDir);
    writeFileSync(
      join(loginFailDir, 'login-callback-failure-cleanup.spec.ts'),
      `import { expect, test, type Cookie } from '@playwright/test';
import { SESSION_COOKIE, revokeContextSessionCookie } from ${JSON.stringify(helpersPath)};

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const stubOrigin = ${JSON.stringify(stub.origin)};
const stubApiUrl = ${JSON.stringify(stub.apiUrl)};

test('forced header assertion failure after /auth/callback revokes issued session in finally', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: stubOrigin });
  let sessionCookie: Cookie | undefined;
  try {
    const page = await context.newPage();
    await page.goto('/');
    const callbackPromise = page.waitForResponse((response) =>
      response.url().startsWith(\`\${stubOrigin}/auth/callback\`),
    );
    await page.getByRole('link', { name: 'Sign in' }).click();
    const callback = await callbackPromise;
    expect(callback.status()).toBe(302);

    const header = (await callback.headerValue('set-cookie')) ?? '';
    const attributes = header
      .split(';')
      .slice(1)
      .map((attribute) => attribute.trim().toLowerCase());
    expect(attributes, 'forced post-callback header assertion').toContain('samesite=lax');

    // Never reached due to the forced header assertion failure above.
    sessionCookie = (await context.cookies(stubOrigin)).find((c) => c.name === SESSION_COOKIE);
  } finally {
    try {
      await revokeContextSessionCookie(context, sessionCookie, {
        apiUrl: stubApiUrl,
        origin: stubOrigin,
      });
    } finally {
      await context.close();
    }
  }
});
`,
    );

    const logoutCountBefore = stub.getStats().logoutCalls;
    const loginFailRun = await runPlaywright(loginFailConfig);
    assert(
      loginFailRun.status !== 0,
      'login-spec forced post-callback failure test unexpectedly passed',
    );
    const loginFailOutput = `${loginFailRun.stdout}\n${loginFailRun.stderr}`;
    assert(
      loginFailOutput.includes('forced post-callback header assertion'),
      `login-spec forced failure did not hit expected post-callback assertion:\n${loginFailOutput}`,
    );
    const statsAfterLoginFail = stub.getStats();
    assert(
      statsAfterLoginFail.callbackCalls === 1,
      `expected 1 /auth/callback request, got ${statsAfterLoginFail.callbackCalls}`,
    );
    assert(
      statsAfterLoginFail.logoutCalls === logoutCountBefore + 1,
      `expected 1 logout request from login-spec finally cleanup, got ${statsAfterLoginFail.logoutCalls - logoutCountBefore}`,
    );
    const replayRes = await fetch(`${stub.apiUrl}/api/v1/me`, {
      headers: { Cookie: `__Host-brinketask-session=${syntheticCallbackCookieValue}` },
    });
    assert(
      replayRes.status === 401,
      `expected original callback session cookie to return 401 after forced failure, got HTTP ${replayRes.status}`,
    );
    for (const secret of namedSecrets) {
      assert(
        !loginFailOutput.includes(secret.value),
        `login-spec forced failure output leaked ${secret.label}`,
      );
    }
    const loginFailScan = scanArtifactsDir(loginFailOut, namedSecrets);
    assert(
      loginFailScan.forbiddenArtifactFiles.length === 0,
      `login-spec forced failure retained forbidden artifact files: ${loginFailScan.forbiddenArtifactFiles.join(', ')}`,
    );
    assert(
      loginFailScan.hits.length === 0,
      `login-spec forced failure leaked secrets into retained artifacts: ${JSON.stringify(loginFailScan.hits)}`,
    );
    console.log(
      'PASS  login-spec forced failure after /auth/callback: session revoked in finally (original cookie -> 401), 0 artifacts/leaks',
    );
    console.log('\nAll E2E artifact hygiene and session revocation checks passed.');
  } finally {
    await stub.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function mkdirSyncIfNeeded(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
