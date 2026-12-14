# P1-T10b search UI implementation report

The sidebar opens task search. Pressing `/` opens the same dialog and focuses its labelled field. Escape dismisses search, clears the query and returns focus to the opener. Keyboard users can Tab through results and press Enter to open the existing detail panel or mobile drawer.

Search trims the query, waits 250 ms, and cancels obsolete requests. Blank and over-limit queries stay local. Results show the task title, list, due date or time where applicable, completion state and parent title for subtasks. Pagination preserves server order. An invalid cursor restarts the query with a notice. Search uses the existing task write actions and refreshes the query after mutations, including undo.

## Verification

The foreground command chain `pnpm typecheck && pnpm lint && pnpm test && pnpm build` passed in the development shell. The standalone run skipped the database-dependent tests. The full `nix flake check --no-write-lock-file -L` passed, including the quality check with private PostgreSQL and the NixOS VM checks. Selected quality-check output:

```text
brinketask-quality> packages/core test:       Tests  464 passed (464)
brinketask-quality> apps/web test:       Tests  218 passed (218)
brinketask-quality> apps/server test:       Tests  370 passed (370)
```

The Chromium audit ran against the production build with fixture API responses. It covered desktop and mobile widths in both themes, keyboard opening and dismissal, detail selection, contrast and minimum target sizes. Output from `pnpm --filter @brinketask/web audit:a11y`:

```text
Accessibility, contrast and target checks passed in both themes and viewports.
```

Screenshots: [desktop light](../design/shots/impl/search-desktop-light.png), [desktop dark](../design/shots/impl/search-desktop-dark.png), [mobile](../design/shots/impl/search-mobile.png).

## Self-review against engineering conventions

- The client parses the shared search response schema and preserves stable API error codes. Query length uses the core constant, and dates use the existing profile-aware formatter.
- Fake timers cover debounce, cancellation, out-of-order resolution, length validation, page append, invalid cursor recovery and retry. Workspace tests check shortcut guards, focus restoration, exact completion and undo requests, and result reload counts.
- Detail editors use instance-specific form and label IDs so a search result can open above an existing editor. The existing completion confirmation, version checks, notices and undo handlers also serve search results.
- The server API, schema, auth, deployment and recurrence contracts are unchanged. The diff is confined to the web client, its tests and audit, screenshots and this report. Reviewed added lines for private data and checked whitespace with `git diff --check`.

## Implementation commits

- `feat: add abortable typed task search client`
- `feat: search tasks from the workspace with keyboard and drawer support`
- `test: verify search requests, keyboard flows and accessibility`
