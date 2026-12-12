# P1-T6 organization UI

The workspace shows Inbox first, then collapsible folders, unfiled lists and tags. Versioned dialogs create, edit and delete all three organization types. They explain deletion consequences and preserve a create ID when retrying the same draft. Inbox has no mutation controls. Task details support moving a parent and changing its tags. A successful move focuses the following row or the list heading.

Lists and folders support native drag and drop and keyboard-accessible move actions within their displayed group. Changing a list’s folder uses its edit dialog. Reorder uses fractional keys and restores the previous order after a failed write. A version conflict reloads the collections. A failed reload offers a retry.

## Verification before fix round 1

| Foreground command | Result |
| --- | --- |
| `pnpm typecheck` | All three packages passed. |
| `pnpm lint` | ESLint and Prettier passed. |
| `pnpm --filter @brinketask/web test` | 150 tests passed. Coverage includes exact CRUD bodies and counts, duplicate names, retry IDs, Inbox protection, move errors, tag replacement, conflict reload, fractional ordering and modal focus. |
| `pnpm build` | Passed. Vite reported a main chunk above its 500 kB advisory threshold. |
| `node dev/testenv/check-organization.mjs` | Headless Chromium loaded the production build with mocked routes. It created a folder and two sibling lists, moved an Inbox task, opened the destination, reordered by keyboard and dragged the list back. Six writes were observed. Focus wrapped inside the dialog, Escape returned focus to its trigger, and moving the last task focused the heading. |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Passed with 426 core, 150 web and 356 server tests, including PostgreSQL integration. The check shut down its database. |
| `git diff --check` and branch diff check | Clean. |

Synthetic captures are in [desktop light](../design/shots/impl/organization-desktop-light.png), [desktop dark](../design/shots/impl/organization-desktop-dark.png) and [mobile drawer](../design/shots/impl/organization-mobile.png).

## Scope and deviations

The API exposes tags and task tag assignments. A cross-list tag view remains for T7/T8. The implementation uses native drag and drop with the existing dialog and select primitives. It adds no dependencies. The sign-out button now has a visible outline in the sidebar.

The browser exercise used synthetic routes. Live OIDC, a shared test pod, physical touch input and assistive technology were outside that run. Subtask cascade behavior was covered by the server suite. Independent cross-review remains part of the repository integration workflow.

## Self-review against docs/CONVENTIONS.md

- Checked create retry identity, PATCH and DELETE versions, full tag replacement only on changes, error announcements and exact mutation counts.
- Checked input trimming against the shared name schema, response parsing against core DTO schemas, focus return, keyboard ordering and Inbox protection.
- Confirmed the diff stays in the web client, its tests, browser verification, captures and this report. Server authorization, database locks, reminders, deployment and recurrence logic retain their existing implementation.
- Reviewed the branch diff for credentials, private identifiers, machine-specific paths and local-file links. Browser fixtures and captures contain synthetic task data.

## Fix round 1

Keyboard Move up and Move down queue the moved row's summary ID just before the optimistic update. A layout effect focuses that summary after the row moves and consumes the ID. Pointer drops use the same reorder operation without requesting focus.

### Commits

- `fix: require confirmation before moving a task`
- `fix: refresh task versions after deleting a tag`
- `fix: reload organization choices after a missing move or tag target`
- `fix: dismiss organization menus and restore focus after reorder`
- `fix: recover organization dialogs from rejected writes`
- `fix: preserve uncached tag assignments on task edits`
- `fix: align organization controls, ordering and retry feedback`
- `fix: keep reorder focus refs out of sidebar rendering`

### Self-review against docs/CONVENTIONS.md

The continuation changes only the sidebar focus handling. The existing regressions exercise both keyboard reorder directions, assert one PATCH per move and check focus on the moved summary. The earlier fixes for move confirmation, tag versions, missing targets, dialog recovery and retry identity ran in the same web suite.

### Foreground verification

All commands exited successfully. The excerpts below reproduce command output verbatim. The web test excerpt starts after the machine-specific working directory.

**`pnpm typecheck`**

```text
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/server typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done
```

**`pnpm lint`**

```text
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
```

**`pnpm --filter @brinketask/web test`**

```text
 Test Files  8 passed (8)
      Tests  165 passed (165)
   Start at  15:56:29
   Duration  10.31s (tests 42%, environment 30%, import 21%, setup 5%, transform 3%)
```

**`pnpm build`**

```text
$ pnpm -r build
packages/core build$ tsc -p tsconfig.build.json
packages/core build: Done
apps/server build$ rolldown -c rolldown.config.ts
apps/web build$ vite build
apps/server build: [log] <DIR>/global.esm-WD3H8PFZ.js.map  asset │ size:   336.33 kB
apps/server build: [log] <DIR>/main.js.map                 asset │ size: 2,932.82 kB
apps/server build: [log] <DIR>/global.esm-WD3H8PFZ.js      chunk │ size:   178.66 kB
apps/server build: [log] <DIR>/main.js                     chunk │ size: 1,363.03 kB
apps/server build: [log]
apps/server build: [success] rolldown v1.4.0 Finished in 234.15 ms
apps/server build: Done
apps/web build: vite v8.4.2 building client environment for production...
apps/web build: transforming...
apps/web build: ✓ 2457 modules transformed.
apps/web build: rendering chunks...
apps/web build: computing gzip size...
apps/web build: dist/index.html                       0.51 kB │ gzip:   0.31 kB
apps/web build: dist/sw.js                          128.25 kB
apps/web build: dist/assets/index-CH8Z_Kgp.css       31.45 kB │ gzip:   6.39 kB
apps/web build: dist/assets/global.esm-Bmos8_cI.js   57.62 kB │ gzip:  19.54 kB │ map:   369.62 kB
apps/web build: dist/assets/index-Byxzkl7b.js       595.26 kB │ gzip: 183.52 kB │ map: 2,735.63 kB
```

**Vite advisory and build result**

```text
apps/web build: (!) Some chunks are larger than 500 kB after minification. Consider:
apps/web build: - Using dynamic import() to code-split the application
apps/web build: - Use build.rolldownOptions.output.codeSplitting to improve chunking: https://rolldown.rs/reference/OutputOptions.codeSplitting
apps/web build: - Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
apps/web build: ✓ built in 736ms
apps/web build: Done
```

**`nix build --no-link .#checks.x86_64-linux.quality -L`**

```text
brinketask-quality> packages/core test:       Tests  426 passed (426)
brinketask-quality> apps/web test:       Tests  165 passed (165)
brinketask-quality> apps/server test:       Tests  356 passed (356)
brinketask-quality> server stopped
```

`git diff --check` passed with empty output.
