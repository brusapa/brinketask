# P1-T9b: Preferences UI, time zone notice and notification prompts

Phase 1b, task 9b (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/preferences-ui` from `main` (after T9a is merged).
Implementer GPT-6.2 Astra. Non-critical -> single reviewer (Gemini if it has quota, otherwise Claude). Folds in issue #20.
Target < ~800 changed lines excluding tests.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.3 (browser-zone notice, preferences), §5.6, §5.8, `design/proposals/gemini-a-v2/` (settings
screen look) and `design/ui-decisions.md`, `docs/api.md` (`/me` from T9a), `apps/web/src/{Settings,Workspace,Notices,
push,Schedule,view-format,theme}.tsx|ts`, issue #20 and the open minors in issue #17 that touch Settings
(aria-current, pushError clearing, removing a non-current device test, permission denial from default state,
`discardDevice()` fingerprint check, SW `open()` focus/navigate race).

## Deliverables
1. **Preferences screen** in Settings: time zone (searchable IANA list, current value), week start, date format, 24 h,
   default all-day reminder time, theme (wire the existing selector to the server value so it follows the user across
   browsers; keep the local fallback while loading). Optimistic save with rollback and a clear error on 409/400.
   All visible dates/times in the app use the preferences (`view-format.ts`), including the date picker week start.
2. **"Switch to <zone>?" notice** (SPEC 5.3): when the browser zone differs from the profile zone, a dismissible notice
   with "Switch" and "Keep <profile zone>"; never changes on its own; dismissal remembered per browser + zone pair; after
   switching, views and schedules refresh.
3. **Notification prompts (issue #20)**: when the user adds a reminder and `Notification.permission === 'default'`, show a
   non-intrusive inline prompt with an "Enable notifications" button (user gesture -> requestPermission + subscribe);
   explain the `denied` state with how to re-enable it in the browser; prefill the device label from the browser/OS
   (e.g. "Chrome on Windows"), keep it editable, and never block enabling on an empty label.
4. The issue #17 Settings/push minors listed above.
5. **Tests** (Vitest + Testing Library, jsdom): preferences load/save/rollback, formatting applied, zone notice logic
   (differs / same / dismissed / switched), prompt shown only in `default`, denied explanation, label prefill, a11y check
   (`pnpm --filter @brinketask/web audit:a11y`) clean on the new screens. i18n: every new string in the catalog.
6. **`tasks/P1-T9b-preferences-ui.REPORT.md`** with screenshots (light and dark) of the preferences screen and the notice.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
