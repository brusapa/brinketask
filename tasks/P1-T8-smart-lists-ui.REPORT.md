# P1-T8 smart lists UI

Today separates overdue tasks from tasks still due today. Tomorrow, Next 7 Days and tag views use the same task rows, detail panel, completion and Undo actions. Rows show list and parent context. Next 7 Days displays all seven server-provided dates and labels empty days “Nothing planned”. Completed shows chronological occurrence history and loads older entries by cursor. Selecting an entry opens its current task in its list. An invalid cursor restarts history at page one and announces the reset.

Sort preferences are stored per view on the device. Lists default to manual order. Cross-list views offer date and priority and default to date because sort keys belong to different lists or sibling groups. Completed follows server chronology. Sidebar counts are omitted.

The server response supplies the next occurrence for the recurring completion toast. The profile locale and time zone determine its presentation. Ending a series uses the ordinary completion notice. The worker sends a refresh message to open windows after a handled, already-handled or stale action. Becoming visible also refreshes the active view. Smart views reload after writes and each navigation reads the selected view anew.

## Verification

All commands ran in the foreground. Package commands and Chromium used the Nix development shell.

| Command | Result |
| --- | --- |
| `pnpm typecheck` | All three packages passed. |
| `pnpm lint` | ESLint passed. Prettier reported “All matched files use Prettier code style!” |
| `pnpm --filter @brinketask/web test` | `Tests  172 passed (172)` |
| `pnpm build` | Production build passed. Vite reported its 500 kB chunk-size advisory. |
| `node dev/testenv/check-smart-lists.mjs` | “Passed all six views, recurring feedback, pagination and three captures.” |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Passed with 459 core, 172 web and 363 server tests. PostgreSQL integration ran and the database stopped. |
| `git diff --check` and branch diff whitespace check | Clean. |

Chromium used mocked routes and synthetic records. It checked the overdue row, next-occurrence toast, enabled Undo, tag navigation, chronological pagination and seven day groups. Vitest exercised Undo, expired cursors, sort persistence, visibility changes and worker messaging. Live OIDC, real push delivery, physical touch input and screen-reader output were outside the browser exercise.

[Desktop light](../design/shots/impl/smart-lists-desktop-light.png) · [Desktop dark](../design/shots/impl/smart-lists-desktop-dark.png) · [Mobile](../design/shots/impl/smart-lists-mobile.png)

## Self-review against docs/CONVENTIONS.md

- Reviewed the shared response schemas, authenticated request helper, versioned mutations and existing conflict recovery. The implementation uses Temporal for calendar display and server groups for view membership.
- Checked exact fetch paths and counts for all three sort modes, cursor encoding and reset, hidden and unrelated event controls, completion and Undo requests, and worker message delivery.
- Reviewed the branch diff for private data, machine-specific paths, local-file links and whitespace. Changes are confined to the web client, verification fixtures, screenshots and this report. The API, database, deployment and frozen context trees retain their existing contracts.
