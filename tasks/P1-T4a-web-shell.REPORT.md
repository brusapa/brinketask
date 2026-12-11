# P1-T4a web shell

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
