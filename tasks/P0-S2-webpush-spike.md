# P0-S2 — Spike: Web Push with Service Worker actions on localhost

Phase 0, spike 2. Branch: `p0/spike-webpush`. Read first: `SPEC-MVP.md` §5.5–5.6 and §7, `DATA-MODEL.md` (push_subscriptions, notification_deliveries, notification_action_tokens).
Everything in English.

## Questions to answer
1. Do Service Worker + Web Push (VAPID) + notification action buttons work on `http://localhost:<port>` (secure context, no TLS) in Chrome/Chromium and Firefox, with the tab closed?
2. Can the Service Worker call an authenticated endpoint for an action (Complete / Snooze) without cookies, using a one-time action token carried in the push payload?
3. How many action buttons does each browser show (`Notification.maxActions`)? What happens with `tag` + `renotify` for de-duplication?
4. Do `Secure` and `__Host-` cookies get set and sent on `http://localhost` in Chrome and Firefox?

## Work
In `spikes/webpush/` (standalone pnpm package): a tiny Node server (Hono) + static page:
- page registers a SW, subscribes with VAPID (keys generated at startup or from env), POSTs the subscription to the server;
- server endpoint to send a test push (payload: title, body, `tag`, action token, actions Complete / Snooze 10 min);
- SW shows the notification with actions; on action click it POSTs `/api/v1/notification-actions` with the token; the server consumes the token atomically (in-memory is fine) and logs the result; second use returns 200 "already handled" with no effect;
- `/cookie-test` endpoint that sets `__Host-sid` (Secure; HttpOnly; SameSite=Lax; Path=/) and an endpoint that echoes received cookies.
Automate what can be automated with Playwright (Chromium and Firefox): SW registration, subscription, cookie behaviour on localhost, and push delivery if feasible in headless mode (if real push delivery cannot be automated headless, document exactly why and provide a manual test script for Bruno to run in his desktop browser through the SSH tunnel).
Bind the server to `127.0.0.1` only.

## Deliverable
`spikes/webpush/VERDICT.md`: answers to the 4 questions per browser with evidence (test output), limitations, recommended libraries (`web-push` or alternative), and the manual verification steps for Bruno (one paragraph, port to tunnel, what he should see).

## Notes for the implementer
- You may use the network and install packages, only inside `spikes/webpush/`.
- Work only on branch `p0/spike-webpush` in your worktree. Commit (author preconfigured); do NOT push or merge.
- When finished, also write `tasks/P0-S2-webpush-spike.REPORT.md` (what was done, commands and results).
