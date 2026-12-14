# Review of PR #30 by GPT-6

The parser uses an injected clock, preserves UTF-16 offsets, and returns civil dates and times across DST gaps and overlaps. The English grammar is isolated behind a language-pack interface, and the change adds no runtime dependency. I found two issues that affect ordinary quick-add use: entity matching scales poorly as both the input and catalog grow, and a recurrence phrase can silently become a one-off due date.

## BLOCKING

None.

## IMPORTANT

- **`packages/core/src/quick-add/parser.ts:46` — Every unknown shortcut scans the entire entity catalog.** A paste containing 100 `#miss` tokens against 100 tags caused 30,000 entity-name reads. Doubling both counts produced 120,000 reads. This is quadratic in the combined input size, despite the report’s linear-time claim, and the UI would pay that cost while typing. Prepare a reusable lookup for each catalog, preserve the exact-case tie-break and documented Unicode equivalence, and add an operation-count regression test with distinct misses as well as repeated ones.
- **`packages/core/src/quick-add/lang-en.ts:235` — A coordinated recurrence leaks its last weekday into the due date.** `Call every monday and friday` produces the title `Call every monday and` and a one-off Friday date. The recurrence guard stops after `monday`, leaving `friday` eligible for extraction. Extend the guard to skip coordinated weekdays, including an attached time, and add a fixed-clock test asserting that the complete phrase stays in the title with no date chip.

## MINOR

- **`docs/domain/quick-add.md:30` — The chip integration example needs to scope dismissals to the input revision.** Dismissing `monday` in `Meet monday` and then replacing it with `friday` leaves the new date dismissed if T11b follows the example and retains the ID set. Both tokens have ID `date:5:11`. Document that callers must clear or reconcile dismissed IDs when the raw input changes. Add the same-length replacement as an integration example.
- **`docs/domain/quick-add.md:92` — Whitespace normalization breaks the stated idempotence guarantee even with no date or token removal.** With an existing tag named `two words`, `Plan #"two  words"` has zero tokens on the first parse. Its normalized title is `Plan #"two words"`, which links the tag on the second parse. General title-only idempotence also conflicts with the requirement to leave a second date visible. Document that the raw input is the source for reparsing, qualify the guarantee to account for normalization, and add this case alongside the existing representative idempotence tests.
- **`packages/core/src/quick-add/lang-en.ts:156` — Relative-date arithmetic can throw for a valid injected clock.** With `now` at `+275760-09-13T00:00[UTC]`, parsing `tomorrow` throws `RangeError`. Handle an unrepresentable result as an unmatched expression across the relative-date paths, or define and enforce a supported clock range at the API boundary. Add a fixed-clock boundary test.

## Verification

- Inspected `git diff origin/main...HEAD`, the task brief, parser implementation, exports, grammar reference, tests, and report. Checked shortcut precedence, quoting, Unicode matching, last-wins fields, date forms, rollover, leap years, recurrence suppression, fixed clocks, UTF-16 spans, dismissal reconstruction, seeded fuzz coverage, and the conventions self-review.
- Ran targeted `node --input-type=module` reproductions using Node 26 native Temporal and temporary copies of the changed modules. Confirmed the operation counts, recurrence extraction, dismissal-ID collision, reparsing behavior, and Temporal range error above.
- `git diff origin/main...HEAD --check` and `git diff --check` passed. `git status --short` showed only the pre-existing untracked evidence file.
- The supplied evidence records a passing Nix quality check. The implementation report records passing typecheck, lint, recursive tests, build, and full flake checks, including 108 quick-add tests. I relied on those results for broad verification as requested.

VERDICT: CHANGES_REQUESTED