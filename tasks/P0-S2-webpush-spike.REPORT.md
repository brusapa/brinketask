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

## Fix round 1

| Item | Change | Verification |
| --- | --- | --- |
| 1. Browser probes | Require the decrypted tag on both engines, and persistent delivery, two-action capacity and same-tag replacement on Chromium. Subscription failures fail by default. | Both live providers accepted the push. Both workers recorded it after tab closure. Only Firefox native display is marked TODO. |
| 2. Cleanup and replay | Cancel repeats after provider 404/410 and check registration identity before delayed sends. | Each fixture counted one transport call through the repeat interval and received 404 on the next send. Expired unused tokens returned 401. Competing actions returned one replay and preserved the first effect. |
| 3. Input validation | Require JSON objects, valid provider endpoints and nonempty string keys before logging the provider. | Malformed request bodies across all three POST routes and invalid subscription fields returned 400. |
| 4. VAPID configuration | Require both keys or neither. | Startup with either key alone failed with the pair-specific message. Both live browsers used generated keys. |
| 5. Worker handling | Guard push parsing inside the event lifetime, catch display errors, give action failure feedback and focus an existing window on body click. | Worker fixtures exercised empty and malformed pushes, HTTP and network failures, rejected display, window focus and opening the app when no window exists. |
| 6. Send delay | Read `SEND_DELAY_MS` with a ten-second default. | Fixtures set zero delay. Browser probes used the default. |
| 7. Offline encryption | Generate a P-256 subscription key and 16-byte auth secret. | Request generation produced aes128gcm ciphertext without the plaintext token and a VAPID authorization header. |
| 8. Production limits and evidence | Updated the verdict with token semantics, revocation history, VAPID rotation, SSRF policy and library tradeoffs. | Checked against SPEC §5.6 and the notification data model. Both test transcripts follow. |

`node --test action.test.js`

```text
✔ worker payload and competing cookie-free actions (168.378603ms)
✔ provider 404 removes subscription and cancels repeat (5313.027521ms)
✔ provider 410 removes subscription and cancels repeat (5313.650028ms)
✔ expired unused token is rejected (116.101546ms)
✔ malformed bodies and invalid subscriptions return 400 (113.090469ms)
✔ partial VAPID configuration explains the required pair (174.362382ms)
✔ Web Push encrypts the action token and signs the provider request offline (6.6286ms)
✔ failed actions show feedback and display failures settle the worker event (2.185612ms)
ℹ tests 8
ℹ suites 0
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 11285.432351
```

`node --test *.test.js`

```text
✔ worker payload and competing cookie-free actions (171.908031ms)
✔ provider 404 removes subscription and cancels repeat (5320.152712ms)
✔ provider 410 removes subscription and cancels repeat (5326.268028ms)
✔ expired unused token is rejected (111.971463ms)
✔ malformed bodies and invalid subscriptions return 400 (116.082041ms)
✔ partial VAPID configuration explains the required pair (176.77965ms)
✔ Web Push encrypts the action token and signs the provider request offline (8.386718ms)
✔ failed actions show feedback and display failures settle the worker event (1.980617ms)
chromium 160.0.8195.19 Secure context: true | Notification.maxActions: 2 SW ready
Cookie echo: secure-sid=spike; __Host-sid=spike
Same-tag notifications: [{"body":"second","actions":["complete","snooze"],"renotify":true}]
Subscription provider Google
Subscription: Subscribed
Push accepted ea02749e-8557-4931-bb1c-1a244b8c6281 1 201
After tab closure: push event true notifications [ 'Test delivery 1' ]
✔ chromium localhost probes (26069.356201ms)
firefox 162.0 Secure context: true | Notification.maxActions: 2 SW ready
Cookie echo: secure-sid=spike; __Host-sid=spike
Same-tag notifications: {"error":"[Exception... \"Failure\"  nsresult: \"0x80004005 (NS_ERROR_FAILURE)\"  location: \"<unknown>\"  data: no]","permission":"granted"}
▶ firefox localhost probes
  ✔ same-tag notification display (0.301493ms) # Headless Firefox cannot display the native notification
Subscription provider Mozilla
Subscription: Subscribed
Push accepted f6c45b8c-d82b-48f9-8eda-5a2e7f016c95 1 201
After tab closure: push event true notifications []
✔ firefox localhost probes (23379.606718ms)
ℹ tests 11
ℹ suites 0
ℹ pass 10
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 1
ℹ duration_ms 49808.180072
```
