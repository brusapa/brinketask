# P1-T6 organization UI

The workspace shows Inbox first, then collapsible folders, unfiled lists and tags. Versioned dialogs create, edit and delete all three organization types. They explain deletion consequences and preserve a create ID when retrying the same draft. Inbox has no mutation controls. Task details support moving a parent and changing its tags. A successful move focuses the following row or the list heading.

Lists and folders support native drag and drop and keyboard-accessible move actions within their displayed group. Changing a list’s folder uses its edit dialog. Reorder uses fractional keys and restores the previous order after a failed write. A version conflict reloads the collections. A failed reload offers a retry.

## Verification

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
