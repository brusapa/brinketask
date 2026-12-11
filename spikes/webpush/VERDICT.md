# Localhost Web Push verdict

The test origin was plain HTTP on `localhost` with an ephemeral port. The Hono listener used IPv4 loopback. Node 26.12.1 and Playwright 1.66.0 ran on Linux. Each browser had a fresh persistent profile.

## Browser observations

| Question | Chromium 160.0.8195.19 | Firefox 162.0 |
| --- | --- | --- |
| 1. Localhost and closed-tab push | Secure context, active worker, real VAPID subscription. The delayed push produced a persistent notification while the app tab was closed. | Secure context, active worker, real VAPID subscription. The worker received the closed-tab push. Headless Firefox returned no persistent notification. |
| 2. Cookie-free action | Worker handler and HTTP endpoint passed the replay test below. Native action click awaits desktop verification. | Same worker and HTTP result. Native action click awaits desktop verification. |
| 3. Buttons and replacement | Maximum **2**. Two shows with the same tag yielded one record with the second body, both actions and `renotify: true`. Visible buttons and repeat alert need desktop observation. | Maximum **2**. With permission granted, direct `showNotification` failed with `NS_ERROR_FAILURE`. Actual button count, replacement and repeat alert remain open on desktop. |
| 4. Cookies over HTTP | Both cookies stored as Secure, HttpOnly, SameSite=Lax, path `/`. Echo returned `secure-sid=spike; __Host-sid=spike`. | Same stored attributes and identical server echo. |

The probe queues a real encrypted push for ten seconds later, closes the tab, and reopens it after twenty seconds to read the worker's cached receipt and the registration's persistent notifications. The browser process stays running. The maximum action count describes API capacity. Only desktop observation can establish which controls the OS actually renders or whether it alerts again.

### Recorded test output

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

## Cookie-free actions

Both browsers use the same worker. In a transport-fixture test the server issued a real token, the worker built the notification from the captured payload, and two competing worker click handlers posted Complete and Snooze with `credentials: 'omit'` to the live HTTP endpoint. Both returned HTTP 200. One returned `handled` and the other `already handled`. An unknown token returned 401 and an unsupported action returned 400. This establishes cookie-free authorization and single consumption for the single-process spike. A native click from either browser still requires desktop verification.

## Limitations / do not copy into phase 1

- **Action tokens.** The spike stores a token hash, tag, expiry and effect in memory. It checks expiry before replay, applies a global action list and reuses the token for a repeated send. SPEC §5.6 and DATA-MODEL `notification_action_tokens` bind each token to the user, notification and current task generation, and store its `allowed_actions`. Production issues per-device sibling tokens, consumes the winning token and applies its effect in one transaction, and invalidates the siblings. A used token returns “already handled” even after expiry.
- **Subscriptions and delivery history.** The spike deletes a registration on provider 404 or 410. Production sets `revoked_at` so delivery history can still reference the subscription. Provider acceptance records the send outcome. The worker receipt establishes decryption, and desktop observation establishes visible rendering.
- **VAPID configuration.** The spike generates a pair at startup unless both key variables are set. Production loads persistent `BRINKETASK_VAPID_*` settings through the environment or their `_FILE` variants. Rotating the key pair invalidates all existing subscriptions and requires each device to subscribe again.
- **Outbound request policy.** The spike limits endpoints to its test providers. Production needs no hostname allowlist because fixed provider lists exclude Edge, Safari and future UnifiedPush deployments. Require HTTPS, resolve the host, reject loopback, private, link-local and reserved addresses for IPv4 and IPv6, and connect only to a validated address. Cap payload size, use short timeouts and disable redirects. **Approved by Bruno 2026-12-11.**
- **Library choice.** Use `web-push` for this Node prototype. It provides VAPID generation and signing, encrypted payloads and provider requests in one tested implementation. A WebCrypto-based alternative could reduce dependency and legacy API exposure. The pinned release uses older crypto dependencies and legacy URL parsing, so reassess maintenance and runtime compatibility before production adoption.
- **Headless verification.** The Firefox display subtest marks the observed `NS_ERROR_FAILURE` with `t.todo`; closed-tab receipt is still required. Both browsers fail on subscription errors or timeouts by default. Setting `ALLOW_OFFLINE_SKIP=1` explicitly permits skipping the subscription-dependent probe.

## Bruno's desktop check

In `spikes/webpush` on the test host, run `pnpm install --frozen-lockfile` and `pnpm start`. On your desktop run `ssh -N -L 8080:127.0.0.1:8080 <user>@<test-host>` and open `http://localhost:8080` in a normal Chrome/Chromium window, then repeat in Firefox. Visit `/cookie-test` and `/cookies` on that origin and check for both cookie names. Return to the page, record the browser version and displayed maximum, click **Subscribe**, grant permission, select **Repeat with the same tag**, and click **Send in 10 seconds**. Once queued, close the tab and leave the browser running with desktop notifications enabled. Look for “Test delivery 1”, then “Test delivery 2” about five seconds later. Record whether one notification remains, whether it alerts again, and which buttons appear when expanded. Click **Complete** and check the server log for the matching tag, `handled`, and `cookie present: false`. Queue another pair, click **Snooze 10 min** on the first before its repeat, then **Complete** on the repeat. Expect one snooze timestamp and an `already handled` entry retaining that timestamp. Record provider errors or missing buttons separately for each browser.
