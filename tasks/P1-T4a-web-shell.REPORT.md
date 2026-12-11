# P1-T4a web shell

## Initial implementation (historical)

After OIDC sign-in the workspace opens the first list returned by the server (Inbox). Quick-add submits on Enter. The detail panel edits title, description, priority and due date and displays hydrated subtasks, checklist entries, recurrence and reminders. Completion offers Undo for six seconds. Deletion offers restore for sixty seconds using the deleted version returned by the API.

The client parses successful responses with the shared DTO schemas. A synchronous submission lock prevents duplicate mutations, and an uncertain create can be retried with the original UUIDv7 and body. Completion and its undo update the list immediately and roll back failed requests. A version conflict fetches the latest task before inviting the user to review it. English UI messages and count plurals use the existing ICU catalog.

## Wireframe and API

The desktop view uses the approved sidebar, task list and detail layout. On mobile a menu switches lists and details occupy the viewport. The native date input and explicit Save changes button support keyboard editing. Appearance and sign-out are in the sidebar. Settings, drag and drop, list creation and scheduling editors are outside T4a. No API gap was found for this slice. No new dependency was needed.

## Verification

The following commands ran in the development shell, all with exit status zero. Selected output lines are reproduced below.

| Command | Output |
| --- | --- |
| `pnpm typecheck` | `apps/web typecheck: Done`, `apps/server typecheck: Done`, `packages/core typecheck: Done` |
| `pnpm lint` | `All matched files use Prettier code style!` |
| `pnpm --filter @brinketask/web test` | `Test Files  3 passed (3)`, `Tests  15 passed (15)` |
| `pnpm --filter @brinketask/web build` | `✓ 2365 modules transformed.`, `✓ built in 282ms` |

A temporary foreground Playwright driver (`node .browser-check.mjs`) opened the production build in Vite preview with synthetic API responses. It opened a task, checked its title, selected dark mode, verified the theme class, closed details with Escape and switched lists at mobile width. It closed Chromium and the preview server before exiting. Output:

```text
PASS desktop light, desktop dark, Escape, mobile list navigation
```

Captures in `design/shots/impl/`: desktop-light and desktop-dark at 1200 × 800, mobile at 390 × 740. The shared test pod was not used. Full flake checks and the cross-family reviews remain for CI and PR review.

## Self-review against docs/CONVENTIONS.md

- All writes use same-origin requests. Session expiry returns to sign-in. Response parsing uses the shared read schemas.
- New IDs are lowercase UUIDv7. The clock supplies only the UUID timestamp. Date edits use the civil date string and preserve existing time and zone when moving a timed due date.
- Mocked-fetch tests check exact mutation counts and payloads, optimistic removal before a deferred response, rollback, restore rejection, version-conflict refresh, theme persistence and translation keys.
- Reviewed the changed paths and scanned added text for sensitive values and private paths. Server, schema, deployment and frozen trees have no changes. The implementation uses the existing API contract.
- `git diff --check` and the branch-wide whitespace check passed.

## Fix round 1

Completing a task moves focus to the next checkbox, the previous checkbox, or quick-add when the list is empty. The completion Undo window now lasts **10 seconds** under SPEC §5.2. Undo follows the list in keyboard order, and hovering or focusing the notice pauses its countdown. Deleted tasks retain the API’s 60-second restore deadline. Errors use a persistent alert region with a localized Dismiss action and a timeout.

Completing or deleting another task preserves the selected draft. A recurring task that advances stays open. Refreshing a version reinitializes the form and keeps the detail panel mounted. A missing task on conflict refresh removes the row and its open panel. Escape closes the panel from within it and returns focus to the originating row when available. Quick-add retains focus during writes. A definitive create rejection releases its UUIDv7, while an uncertain result retains the original ID and body.

The shell uses shadcn Button, Input, Textarea, NativeSelect, Checkbox and Sheet with the existing semantic tokens. On mobile the sheet traps focus and the workspace behind it is inert. The date editor uses the browser date picker through Input. Notices use the shell’s live regions and shadcn buttons for Undo and Dismiss. Display dates and reminder times use Temporal with the active UI language. Recurrence displays the localized “Repeats” label.

### Verification

| Foreground command | Result |
| --- | --- |
| `pnpm typecheck` | `apps/web typecheck: Done`, `apps/server typecheck: Done`, `packages/core typecheck: Done` |
| `pnpm lint` | `All matched files use Prettier code style!` |
| `pnpm --filter @brinketask/web test` | `Test Files  3 passed (3)`, `Tests  29 passed (29)` |
| `pnpm build` | `apps/web build: Done`, `apps/server build: Done`, `packages/core build: Done`. Vite reported a 535.80 kB minified entry chunk, 166.29 kB gzipped. |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Exit 0 with the updated dependency hash. Core passed 422 tests, web passed 29, and server passed 343 with PostgreSQL. |
| `nix fmt -- --fail-on-change` | `formatted 10 files (0 changed) in 148ms` |

A foreground Playwright run exercised the production build with synthetic API responses. Chromium verified the 24 px minimum targets, localized dates, manual light mode on a dark OS, mobile focus trapping and inertness, error dismissal inside the sheet, Escape focus restoration, drafts across viewport changes, mobile list navigation and quick-add focus during a delayed create. The three refreshed captures are in [design/shots/impl](../design/shots/impl/).

Self-review against [the engineering conventions](../docs/CONVENTIONS.md) included exact create bodies and request counts, typed error handling, Temporal bootstrap and the changed-file and whitespace checks. Temporarily removing the focus, selection, conflict-refresh and rejected-ID fixes produced 10 failing regression cases. All 29 web tests passed with the fixes restored.

### Deferred work

- **T4b** will add the “Complete subtasks too?” prompt and the recurrence and reminder editors.
- **Gemini m-3 polish** still includes clearer zero-offset reminder wording, inline feedback on whitespace-only titles and an ID tie-breaker for equal sort keys. This round addressed the loading state on list retry and the priority selector’s chevron spacing.
