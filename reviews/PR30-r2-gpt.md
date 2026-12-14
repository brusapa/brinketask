# Review round 2 of PR #30 by GPT-6

## New findings

- **IMPORTANT — `packages/core/src/quick-add/parser.ts:21`.** The new lookup changes which existing tags and lists a shortcut selects. The previous English accent-sensitive collator treats Greek `σ` and `ς` as equal. Locale lowercasing plus NFC gives them different keys, so `#ς` now misses a tag named `σ`. I confirmed the difference in Node. Keep the exact-name map and use a collation-compatible index for fallback matches. One option is to sort and group the catalog once with the original collator, retain the first catalog entry in each group, and binary-search the groups. Add the sigma pair as a regression test alongside the operation-count test.
- **MINOR — `packages/core/src/quick-add/lang-en.ts:310`.** An out-of-range date can still assign a different due date because the scanner retries inside the failed expression. With a Monday week start and `now` on `+275760-09-10`, `Plan next friday` extracts `friday` as September 12 of the **current** week. At the maximum clock, `Plan tomorrow 21:00` extracts `21:00` on **today’s** date. I reproduced both through the English language pack. Distinguish a recognized but unrepresentable expression from an unrecognized word, and skip its full span, including any attached time. Add both cases to the boundary table.

## Previous findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| 1. Catalog lookup cost and matching semantics | Partially resolved | Each catalog is indexed on first use. The regression test covers 100 distinct and 100 repeated misses against 100 tags and 100 lists, asserting exactly 100 name reads per catalog in each case. Exact spelling and first-entry precedence are preserved. The Unicode fallback regression remains. |
| 2. Coordinated recurrence weekdays | Resolved | The guard consumes weekday lists joined by commas or `and`, including a trailing time. Fixed-clock cases cover both requested phrases and an independent `tomorrow` later in the title. A direct check of `Call every monday and friday at 9am` returned no date. |
| 3. Dismissal ID scope | Resolved | `docs/domain/quick-add.md:31` explains why `Meet monday` and `Meet friday` both produce `date:5:11` and directs callers to clear or reconcile dismissals on edit. |
| 4. Title reparsing and whitespace | Resolved | `docs/domain/quick-add.md:93` identifies `result.input` as the reparsing source. `packages/core/src/quick-add/parser.test.ts:1093` covers the double-space quoted tag that becomes a match after title normalization. |
| 5. Temporal boundary handling | Partially resolved | The original standalone `tomorrow` exception is fixed. Checked arithmetic also covers weekdays, next week, numeric dates, and bare-time rollover. Compound expressions can still yield a spurious date, as reproduced above. |
| 6. Fix report and verification | Resolved | `tasks/P1-T11a-quick-add-parser.REPORT.md:117` records the fixes and passing typecheck, lint, and core tests. The changes are split into focused Conventional Commits. |

## Verification

Reviewed the changes from the round-one review commit `b52f0a3` through `12cd3f7`. Both `git diff b52f0a3..HEAD --check` and `git diff --check` passed. The supplied evidence records a passing Nix quality check for this head and lists the full CI flake check as pending. I ran only the targeted reproductions above and made no tracked changes.

VERDICT: CHANGES_REQUESTED