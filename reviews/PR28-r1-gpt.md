# Review of PR #28 by GPT-6

## Summary

The search query scopes results and hydration to active list membership in one repeatable-read snapshot. The composite parent foreign key keeps subtask parent titles within the same list. Soft-delete filters, literal `ILIKE` escaping, and the four-column keyset predicate match the intended behavior. The reported plan for 6,000 tasks uses all three GIN indexes without a sequential scan on `tasks`.

## IMPORTANT

- `apps/server/src/tasks/routes.ts:168` — The HTTP parser silently accepts inputs the shared schema rejects. With `q=test`, a misspelled `limti=1` returns the default page size, `limit=` also defaults to 20, and `cursor=` silently restarts pagination. The parser drops these parameters before Zod sees them. Pass the complete query object to the strict schema, convert a supplied `limit` only after validating its decimal syntax, and preserve a supplied empty cursor for validation. Add HTTP assertions for `400 unknown_field`, `400 invalid_limit`, and `400 invalid_cursor` respectively. The existing schema tests exercise the validator directly and miss this route behavior.

## MINOR

- `DATA-MODEL.md:89` — The data model still specifies a correlated `EXISTS` for checklist matches. The implementation unions matching checklist task IDs with the title and description candidates, and the report gives the index-planning reason. Update the data model to describe that query so future changes preserve the measured plan.

## Verification

- `git diff origin/main...HEAD` and `git diff --check origin/main...HEAD` — reviewed the changes against the brief. The whitespace check passed. Migration `0006` adds only the partial checklist index and reuses the extension, generated column, and task indexes already present on `main`.
- `node --input-type=module` — ran the route’s parameter-normalization code against all three cases above. Each produced exactly `{"q":"test"}` before validation.
- Inspected the PostgreSQL integration assertions for matching, ranking, accents, punctuation, two-user isolation, soft deletes, authentication, and pagination across an intervening insert. The pagination test compares the combined pages with the original ordered IDs and checks the distinct count.
- `.review-evidence.md` records a passing Nix quality build at reviewed HEAD `55c8430`, including the PostgreSQL search tests. The implementation report records passing typecheck, lint, tests, build, Drizzle checks, and a local full flake check. `gh pr checks 28` showed the GitHub flake check was still pending at review time.

VERDICT: CHANGES_REQUESTED