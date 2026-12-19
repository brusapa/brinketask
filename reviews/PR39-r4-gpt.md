# Review round 4 of PR #39 by GPT-6

Both round-3 findings are resolved at `0585809`. The native and container restore procedures stop the application before checking the dump and read the archive’s table data before issuing `DROP DATABASE`. I found no new BLOCKING, IMPORTANT, or MINOR findings in the delta from `d868c42`.

## Round-3 findings and fix brief

| Finding or brief item | Status | Evidence |
| --- | --- | --- |
| Stop the application before archive preflight on every platform | Resolved | The native and Compose blocks stop the app before `test -r`. The Quadlet instructions specify the equivalent user-service stop and database-container command. I ran both shell blocks with a missing dump and stubbed service commands. Each invoked only the stop command and exited `1`. See `docs/deployment.md:719`, `:767`, and `:792`. |
| Read the full archive before dropping the database | Resolved | Both blocks run `pg_restore --file=-` against the dump before the first database command. A read failure exits the fail-fast shell. See `docs/deployment.md:771` and `:796`. |
| Run and record a data-block truncation control | Resolved | `tasks/P1-T15-release-and-deployment.REPORT.md` records that the TOC check returned `0` on the truncated dump, while the full read returned `1` and the live marker table survived. With the valid dump, the restore removed that table and the application-role queries passed. |
| Update the report, keep commits focused, and check the diff | Resolved | `a017eaa` changes the deployment guide and `0585809` records the results. `git diff --check` passed. No workflow changed, so the brief’s conditional actionlint step did not apply. |

## Earlier findings

The round-four delta preserves the following resolutions. Duplicate findings from the two reviewers share a row.

| Round | Finding | Status and evidence |
| --- | --- | --- |
| 2 | Restarting the newer release during rollback | Resolved. Both restore blocks end after verification. The rollback instructions then select the previous generation or image before starting the app. |
| 2 | Continuing after a restore or verification failure | Resolved. Both blocks use fail-fast Bash, `pg_restore --exit-on-error`, and `psql` with `ON_ERROR_STOP`. The round-3 fixes also close the missing- and truncated-dump paths. |
| 2 | Duplicate full checks on pushes to main | Resolved. `.github/workflows/ci.yml:18` defines one full-check job, and publication depends on it at line 141. |
| 2 | Invalid trusted-proxy placeholder | Resolved. The Compose example leaves the value empty and the Quadlet example comments it out. |
| 2 | Unreliable proxy-peer discovery | Resolved. The guide explains how to observe the immediate peer through a new session with proxy trust unset. |
| 1 | Incorrect restore ownership and stale schema objects | Resolved. Both procedures recreate the database with the application role as owner, restore under that role, and query application and migration tables. The recorded valid-dump control found zero objects with unexpected owners. |
| 1 | Shell-dependent Quadlet app healthcheck | Resolved. The app unit inherits the image’s exec-form probe, as confirmed by the previously recorded generator dry run. |
| 1 | Attempt to enable generated Quadlet services | Resolved. The guide reloads the generator and starts the app unit. Its dependency starts the database service. |
| 1 | Missing upgrade path for existing Compose installations | Resolved. The upgrade instructions retain the existing database, OIDC, and VAPID credentials and map both legacy scheduler settings. |
| 1 | Publication before full CI or from an unrelated tag | Resolved. The workflow checks release-tag ancestry at `.github/workflows/ci.yml:98` and requires both same-run verification jobs at line 141. |
| 1 | Incorrect trusted peer in container examples | Resolved. The guide accounts for bridge and rootless forwarding and explains how to identify the peer the app sees. |
| 1 | Registry visibility omitted | Resolved. The guide covers first-publication visibility and authenticated pulls while the package is private. |
| 1 | Incorrect Compose VAPID variable names | Resolved. The no-push instructions name the Compose inputs `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. |
| 1 | Native health probe omitted bind settings | Resolved. The administrator-shell example passes the configured `HOST` and `PORT`. |
| 1 | Prohibited URI prefix in the review record | Resolved. The corrected review uses “file URIs.” |

## Verification

I reviewed the deployment-guide and report changes since `d868c42` and checked the rollback cross-references against both restore blocks. `git diff --check` passed for the round delta and the full PR. The missing-dump control was run independently in this review. The PostgreSQL truncation and successful-restore results come from the implementation report. The supplied evidence records a passing quality build and CI pending at push time. No tracked files were changed.

VERDICT: APPROVE