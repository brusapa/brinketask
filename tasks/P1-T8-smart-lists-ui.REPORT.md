# P1-T8 smart lists UI

Today separates overdue tasks from tasks still due today. Tomorrow, Next 7 Days and tag views use the same task rows, detail panel, completion and Undo actions. Rows show list and parent context. Next 7 Days displays all seven server-provided dates and labels empty days “Nothing planned”. Completed shows chronological occurrence history and loads older entries by cursor. Selecting an entry opens its current task in its list. An invalid cursor restarts history at page one and announces the reset.

Sort preferences are stored per view on the device. Lists default to manual order. Cross-list views offer date and priority and default to date because sort keys belong to different lists or sibling groups. Completed follows server chronology. Sidebar counts are omitted.

The server response supplies the next occurrence for the recurring completion toast. The profile locale and time zone determine its presentation. Ending a series uses the ordinary completion notice. The worker sends a refresh message to open windows after a handled, already-handled or stale action. Becoming visible also refreshes the active view. Smart views reload after writes and each navigation reads the selected view anew.

## Verification before fix round 1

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

## Fix round 1

Verified the five existing fix commits against both reviews and the seven accepted items. Two assertions needed stronger coverage. The updated workspace tests use distinct profile and list IDs for sort persistence and exercise a linked task that disappears from the open list during refresh.

| Item | Behavior verified |
| --- | --- |
| 1. Task-list refresh | Completing a task in Today puts focus on its neighbour. The same checkbox stays focused while the list is busy and after the response. A focused Inbox checkbox also survives a visibility refresh. |
| 2. Completed pagination | A first-page refresh updates the focused entry in place. After Load more, a visibility change preserves the older entry and focus and sends no history request. An invalid cursor still restarts at page one. |
| 3. Move focus | Moving a task between lists while viewing Today updates its list label. Closing Detail returns focus to that task’s row. |
| 4. Organization changes | List edits and deletions and tag deletions invalidate tasks after organization reload. Tests assert the Today request after list deletion and the switch to Inbox after active-tag deletion, including the exact sequence of reads while the tag reload is pending. |
| 5. Selection and Undo | When a selected task leaves Today, a later refresh can bring the row back with Detail closed. A notification-linked task stays selected and receives fresh details when it leaves its open list. A rejected recurring Undo refetches Today and keeps the advanced occurrence out of the results. |
| 6. Recovery, preferences and accessibility | A missing tag reloads the sidebar. Sort preferences use the profile and view IDs. Changing sort after a load error shows loading and clears the error on success. A successful completion refresh preserves Undo. Each view has a persistent status for loading and overall emptiness, with plain text for empty sections. Timed rows carry their instant or local date and time. The three components follow the React import order, the sidebar spacing nit is resolved, and Chromium uses the fixed example origin. |
| 7. Formatting and worker outcomes | With the en-GB locale in Europe/Madrid, a pinned due instant and a completion just before UTC midnight display on the following day. The floating time and all-day date keep their civil values. Worker tests count one change notification for handled, already-handled and stale responses, and zero for a body click, an app-open response or a failed request. |

### Self-review against docs/CONVENTIONS.md

Reviewed the refresh and pagination effects, focus targets, request ordering and error paths. In a temporary copy, clearing selection for the linked task made its Detail assertion fail. Using the list ID for the sort preference made the profile-key assertion fail. Both tests passed against the committed implementation. The browser check used synthetic routes and wrote its three captures to a temporary directory. Remaining review suggestions are deferred to issue #17.

### Foreground verification

The following are verbatim output excerpts from successful commands. The Vitest directory banner is omitted because it includes the local checkout path.

`pnpm typecheck`

```text
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/server typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done
```

`pnpm lint`

```text
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
```

`pnpm --filter @brinketask/web test`

```text
 Test Files  9 passed (9)
      Tests  183 passed (183)
   Start at  21:09:23
   Duration  11.87s (tests 39%, environment 33%, import 17%, setup 8%, transform 3%)
```

`pnpm build`

```text
packages/core build: Done
apps/server build: Done
apps/web build: (!) Some chunks are larger than 500 kB after minification. Consider:
apps/web build: ✓ built in 621ms
apps/web build: Done
```

`node dev/testenv/check-smart-lists.mjs`

```text
Passed all six views, recurring feedback, pagination and three captures.
```

`nix build --no-link .#checks.x86_64-linux.quality -L`

```text
brinketask-quality> packages/core test:       Tests  459 passed (459)
brinketask-quality> apps/web test:       Tests  183 passed (183)
brinketask-quality> apps/server test:       Tests  363 passed (363)
brinketask-quality> server stopped
```

`git diff --check` and the round-wide whitespace check both exited successfully with no output.

## Fix round 2

- `fix: preserve task action alerts after a successful refresh` marks the notice from a failed task load. A successful load clears that notice. Today keeps the action alert visible after a rejected Undo, a task version conflict, or a completion attempt on a missing task.
- `fix: refresh smart lists after sidebar mutation conflicts` applies the same task refresh decision on success and on conflict recovery. When another tab has already deleted a list, the sidebar reloads the organization and Today drops the deleted list’s tasks.

### Self-review against docs/CONVENTIONS.md

Ran the regression assertions against the original implementation first. All three Today alerts were empty after the refetch, and the deleted list’s task remained visible after the sidebar received a 404. The tests check the rendered rows, alert text and exact request sequence. The existing successful load-retry test also passed with the fixes.

### Foreground verification

Verbatim output excerpts follow. The negative control against the original code produced:

```text
 Test Files  1 failed (1)
      Tests  4 failed | 1 passed | 106 skipped (111)
```

The focused run with both fixes and the load-retry case produced:

```text
 Test Files  1 passed (1)
      Tests  6 passed | 105 skipped (111)
```

`pnpm typecheck`

```text
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/server typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done
```

`pnpm lint`

```text
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
```

`pnpm --filter @brinketask/web test`

```text
 Test Files  9 passed (9)
      Tests  186 passed (186)
   Start at  22:09:54
   Duration  12.14s (tests 41%, environment 23%, import 21%, setup 9%, transform 6%)
```

`pnpm build`

```text
packages/core build: Done
apps/server build: Done
apps/web build: (!) Some chunks are larger than 500 kB after minification. Consider:
apps/web build: ✓ built in 757ms
apps/web build: Done
```

`nix build --no-link .#checks.x86_64-linux.quality -L` exited with code 139 during lint on its first run. The same command passed on retry, including PostgreSQL integration tests.

```text
brinketask-quality> packages/core test:       Tests  459 passed (459)
brinketask-quality> apps/web test:       Tests  186 passed (186)
brinketask-quality> apps/server test:       Tests  363 passed (363)
brinketask-quality> server stopped
```

`git diff --check` passed with no output. Reviewed the round’s diff for private data and machine-specific paths.
