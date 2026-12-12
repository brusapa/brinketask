# P1-T6: Organization UI (folders, lists, tags, move, reorder)

Phase 1b, task 6. Branch `p1/organization-ui` from `main`. Implementer GPT-6.2 Astra (codex). Non-critical UI ->
reviewers Claude + Gemini are NOT both required: one reviewer is enough, but run the standard two if quota allows
(Hermes decides). The organization backend (P1-T5, `docs/api.md` sections Folders, Lists, Tags, and `tagIds` on tasks)
is merged. The server and `packages/core` are NOT modified unless a real bug blocks the task (then document it in
the report and make the smallest fix with a test).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.1, §5.2, §5.7,
§5.8 (accessibility), `docs/api.md` (Folders, Lists, Tags, Tasks), `packages/core/src/org-schemas.ts` (reuse schemas
and DTO types, never redefine), `packages/core/src/sort-key.ts` (fractional keys), existing `apps/web/src/*`
(`Workspace.tsx`, `api/tasks.ts`, `Detail.tsx`, `TaskList.tsx`, shadcn primitives in `components/ui`).
Everything in English; no secrets, IPs, hostnames or absolute paths.

## Deliverables (keep the diff < ~800 changed lines excluding tests, lockfile and screenshots; split if larger)
1. **API client** (`apps/web/src/api/org.ts`): typed calls for folders, lists, tags (list/create/patch/delete) using the
   core schemas to parse responses. Client-generated UUIDv7 ids on create (retry-safe). Version handling: send `version`
   on PATCH/DELETE; map `409 version_conflict` to a "changed elsewhere, reloaded" notice and refetch; map
   `409 tag_name_conflict` to an inline field error; `inbox_immutable` never reachable from the UI (controls hidden/disabled).
2. **Sidebar**: Inbox, then folders (collapsible, one level) containing their lists, then lists without a folder, then a
   Tags section. Active item highlighted (`aria-current`), colors as a dot with a text-visible name (never color-only).
   Selecting a list shows its tasks (existing flow); selecting a tag is wired only as far as the backend allows today
   (if there is no tag-filter endpoint yet, show the tag in the sidebar and in task detail, and leave the tag *view*
   to T7/T8; do not filter client-side across lists).
3. **Create/edit/delete dialogs** (shadcn Dialog; focus trapped, Esc closes, focus returns to the trigger):
   folder (name), list (name, color, folder), tag (name, color from a fixed accessible palette plus none). Delete
   confirmations state the consequence ("its tasks are deleted", "its lists stay without a folder"). Field validation
   mirrors the server (trimmed 1-100 chars).
4. **Move task to list**: "Move to list" control in the task detail (select/menu listing all lists; Inbox included);
   moving a parent moves its subtasks (server does it); the list view updates and focus lands on the next row or the
   list heading. Errors (404/409) show a notice, no silent failure.
5. **Task tags**: add/remove tags in the task detail via `tagIds` (multi-select with accessible labels; creating a tag
   inline is optional). PATCH sends the full `tagIds` array only when changed.
6. **Reorder**: lists and folders get "Move up" / "Move down" menu items (keyboard and screen-reader path, WCAG 2.5.7)
   AND pointer drag-and-drop (dnd-kit or a small native implementation; if you add a dependency, update the `pnpmDeps`
   hash in `nix/package.nix`). New sort keys via `generateKeyBetween` of the neighbours; PATCH `sortKey` with `version`;
   optimistic update with rollback on error. Inbox is not movable.
7. **a11y/i18n**: every string in `en.json` (ICU), labelled controls, status/errors in live regions, targets >= 24 px,
   light/dark, mobile layout (sidebar as the existing drawer).
8. **Tests** (vitest, fixed clocks, mocked `fetch`): exact request bodies and counts for each create/edit/delete/move/
   reorder path; conflict and error paths; Inbox immutability; keyboard reorder produces exactly one PATCH with a key
   strictly between neighbours; dialog focus management. Fix the sidebar-related minors in issue #17 only when trivial.
9. **Browser check**: build, and in headless Chromium (Playwright via `nix develop`) exercise create folder -> create list in
   it -> move a task there -> move list up, against mocked API routes. Screenshots (desktop light/dark, mobile) under
   `design/shots/impl/` (synthetic data only). Say plainly what was not exercised.
10. **Report** `tasks/P1-T6-organization-ui.REPORT.md`: built, commands + results, deviations, and a "self-review
    against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm --filter @brinketask/web test`, `pnpm build` and
`nix build .#checks.x86_64-linux.quality` pass; `git diff --check` clean; no `file://`, secrets, IPs or absolute paths.
Small Conventional Commits. Do not push or merge.
