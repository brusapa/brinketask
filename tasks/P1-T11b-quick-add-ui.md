# P1-T11b: Quick add UI (chips) wired to the quick-add parser

Phase 1b, task 11b. Branch `p1/quick-add-ui` from `main`. Implementer GPT-6.2 Astra (codex). Non-critical UI: one
reviewer (Claude via CLI). The parser (P1-T11a, `parseQuickAdd` / `applyDismissals`, contract in
`docs/domain/quick-add.md`) is merged. `packages/core` and the server are NOT modified unless a real bug blocks the
task (document it in the report; smallest fix with a test).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (self-review against it before finishing), `SPEC-MVP.md` §5.7 (quick add),
`docs/domain/quick-add.md` (token IDs are offset-derived: clear/reconcile dismissed IDs whenever the raw input changes),
`docs/api.md` (task create), existing `apps/web/src/TaskList.tsx` (the current title-only `add()` with idempotent
`pendingCreate`), `Workspace.tsx`, `api.ts`/`api/*`, `Notices.tsx`, `view-format.ts`, shadcn primitives in
`components/ui`. Everything in English; no secrets, IPs, hostnames or absolute paths.

## Deliverables (keep the diff < ~700 changed lines excluding tests and screenshots)
1. **Parse as you type** in the existing quick-add input of every view: call `parseQuickAdd(input, ctx)` with `now` =
   current instant in the user's profile time zone (inject a clock; fixed in tests), `tags`/`lists` from the loaded
   organization, English locale. Pure derivation (no effects needed); never throws on user text.
2. **Chips** below/next to the input: one dismissible chip per active token (tag, priority, list, date/time), labelled
   with the resolved value (tag name, list name, formatted date/time with existing formatters), `aria-label` describing
   the action ("Remove tag work"), >= 24 px targets, keyboard operable, polite live region for add/remove. Dismissed
   token IDs live in component state and are cleared/reconciled whenever the raw input changes in a way that moves or
   changes tokens (per docs); dismissing restores the text in the title via `applyDismissals`.
3. **Submit** creates the task with the parsed `title`, `tagIds`, `priority`, `listId` (list token overrides the current
   view's list; create in the current list otherwise), and due date/time (all-day vs datetime in the profile time zone,
   using the existing create API fields; look at `docs/api.md` for exact shape). Keep the idempotent retry behaviour
   (`pendingCreate` fingerprint must cover the NEW request fields). Empty title after parsing -> do not submit, show the
   existing validation style. Tokens for unknown tags/lists remain plain text (parser guarantees; test it).
4. **Smart views**: in Today/Tomorrow/Next 7 Days/Completed/search views keep current behaviour for where quick add
   exists; a parsed list token must still work. Do not regress focus handling from PRs #24/#26/#29.
5. **a11y/i18n**: all strings in `en.json` (ICU); extend the a11y harness if it covers the quick-add view; light/dark;
   mobile layout intact.
6. **Tests**: fixed clock; cover chips for each token type, dismiss restores text, editing input clears stale dismissals
   (the `monday` -> `friday` collision case), unknown tag/list stay text, list override, create payload exactness
   (tags, priority, date kinds incl. a non-UTC time zone), idempotent retry with changed chips, empty-title rejection.
7. Report `tasks/P1-T11b-quick-add-ui.REPORT.md` (what, tests, self-review vs CONVENTIONS.md).

## Verify before finishing
`pnpm typecheck && pnpm lint && pnpm test && pnpm build`, `git diff --check`, grep for `10.80.`, `/home/`, `file://`.
Conventional Commits in small logical commits. Do not push.
