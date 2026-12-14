# P1-T13b: Notification report view (Settings)

Phase 1b, task 13b. Branch `p1/notification-report-ui` from `main` (after T13a). Implementer GPT-6.2 Astra.
Non-critical -> single reviewer (Gemini). Small task (target < ~400 changed lines excluding tests).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §9 (report), `docs/api.md` (`/notifications/report` from T13a), `apps/web/src/Settings.tsx`,
`design/proposals/gemini-a-v2/` for the look.

## Deliverables
1. Settings > Notifications > **Report**: range selector (7 / 14 / 30 days), the counters (scheduled, accepted, failed,
   gone, expired, cancelled, clicked, actioned by action), latency p50/p95/max and "accepted within 60 s" with a clear
   pass/fail against the 100% target, and the daily series as an accessible table (a chart is optional; if added, it must
   have a text alternative). Empty and error states. Preferences-aware dates (T9b).
2. Tests (jsdom): rendering of a fixture, empty state, error state, a11y audit clean; i18n strings in the catalog.
3. `tasks/P1-T13b-notification-report-ui.REPORT.md` with screenshots (light and dark).

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
