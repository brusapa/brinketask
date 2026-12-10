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

```text
✔ worker payloadand competing cookie-free actions (10173.23149ms)
chromium 160.0.8195.19 Secure context: true | Notification.maxActions: 2 SW ready
Cookie echo: secure-sid=spike; __Host-sid=spike
Same-tag notifications: [{"body":"second","actions":["complete","snooze"],"renotify":true}]
Subscription provider https://jmt17.google.com
Subscription: Subscribed
Push accepted 3b9590e8-b02d-4d22-99b7-930b4a3b21c3 1 201
After tab closure: push event true notifications [ 'Test delivery 1' ]
✔ chromium localhost probes (24861.288321ms)
firefox 162.0 Secure context: true | Notification.maxActions: 2 SW ready
Cookie echo: secure-sid=spike; __Host-sid=spike
Same-tag notifications: {"error":"[Exception... \"Failure\"  nsresult: \"0x80004005 (NS_ERROR_FAILURE)\"  location: \"<unknown>\"  data: no]","permission":"granted"}
Subscription provider https://updates.push.services.mozilla.com
Subscription: Subscribed
Push accepted d6647704-03d3-4082-9033-9a175ae949f0 1 201
After tab closure: push event true notifications []
✔ firefox localhost probes (22940.351499ms)
ℹ Native notification not confirmed. See provider and worker observations.
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 48140.714408
```

## Cookie-free actions

Both browsers use the same worker. In a transport-fixture test the server issued a real token, the worker built the notification from the captured payload, and two competing worker click handlers posted Complete and Snooze with `credentials: 'omit'` to the live HTTP endpoint. Both returned HTTP 200. One returned `handled` and the other `already handled`. An unknown token returned 401 and an unsupported action returned 400. This establishes cookie-free authorization and single consumption for the single-process spike. A native click from either browser still requires desktop verification.

Use Hono and `web-push` for the Node prototype. The latter handles VAPID key generation, signing, payload encryption and provider requests. A provider acceptance is a delivery-log event. Only the worker and the desktop observer can establish that a notification was displayed. Each test send represents one reminder on one device, with a 24-hour token stored by hash. A repeat send shares the tag and token. Device registrations, action effects and jobs live in memory. Production still needs persistent job/generation checks and transactional cross-device consumption as specified in the data model.

## Bruno's desktop check

In `spikes/webpush` on the test host, run `pnpm install --frozen-lockfile` and `pnpm start`. On your desktop run `ssh -N -L 8080:127.0.0.1:8080 <user>@<test-host>` and open `http://localhost:8080` in a normal Chrome/Chromium window, then repeat in Firefox. Visit `/cookie-test` and `/cookies` on that origin and check for both cookie names. Return to the page, record the browser version and displayed maximum, click **Subscribe**, grant permission, select **Repeat with the same tag**, and click **Send in 10 seconds**. Once queued, close the tab and leave the browser running with desktop notifications enabled. Look for “Test delivery 1”, then “Test delivery 2” about five seconds later. Record whether one notification remains, whether it alerts again, and which buttons appear when expanded. Click **Complete** and check the server log for the matching tag, `handled`, and `cookie present: false`. Queue another pair, click **Snooze 10 min** on the first before its repeat, then **Complete** on the repeat. Expect one snooze timestamp and an `already handled` entry retaining that timestamp. Record provider errors or missing buttons separately for each browser.
