# P0-S2 implementation report

Implemented the standalone Hono server, subscription page, Service Worker, localhost cookie probe, and Playwright probes under `spikes/webpush/`. The delayed send lets Bruno close the page before delivery. A second send can reuse the tag and token. The worker opens the page on a body click and posts named actions without credentials. The server logs provider status, removes stale subscriptions on 404/410, and applies one in-memory completion or ten-minute snooze per token. A test-only transport fixture exercises the real action endpoint and worker handlers without contacting a push provider.

## Reproduction

From `spikes/webpush/` with Node and pnpm 10.30.0:

```sh
pnpm install --frozen-lockfile
export PLAYWRIGHT_BROWSERS_PATH="$PWD/.cache/browsers"
pnpm exec playwright install chromium firefox
pnpm test
pnpm start
```

The implementation run bootstrapped pnpm under `.cache/bootstrap` using npm, installed dependencies with `pnpm install --store-dir .cache/store`, and used the package-local Playwright binaries. The server defaults to port 8080. Set `PORT` to change it. By default the server generates new VAPID keys per process. Set both `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` to reuse a pair across restarts. The page replaces a subscription if its key changes. Set `VAPID_SUBJECT` to configure the contact URI.

## Results

The initial Playwright Chromium headless shell rejected subscription with “Registration failed - permission denied”. Firefox's default automation profile disabled the push connection and set the push server URL to an empty string. The final probes use persistent profiles, full Chromium in headless mode with background networking enabled, and Firefox with the Mozilla push service enabled. Both registered a worker on plain HTTP localhost, reported two maximum actions, and returned both Secure cookies to the echo endpoint. The fixture verified a single effect for two concurrent action requests. See [the verdict](../spikes/webpush/VERDICT.md) for per-browser delivery evidence, the distinction between browser state and visible OS notifications, and Bruno's desktop verification procedure.

Final `pnpm test` result was 3 passed, 0 failed in 48.1 seconds. Both providers returned HTTP 201 and both workers recorded the closed-tab push. Chromium retained the notification. Firefox returned an empty notification list and its direct display probe reported `NS_ERROR_FAILURE`. Desktop rendering, repeat alerts and physical button clicks remain for Bruno to verify.
