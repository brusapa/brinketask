# Review round 3 of PR #39 by GPT-6

Two restore issues remain at `d868c42`. A failed archive preflight leaves the current release running, and the preflight can accept a truncated dump before the procedure drops the live database. The CI consolidation and proxy fixes resolve their findings.

## New findings

### IMPORTANT

1. **Archive preflight can exit before stopping the application.** At `docs/deployment.md:764` and `docs/deployment.md:786`, `set -e` makes a missing or unreadable dump exit the block before the stop command at lines 767 and 789. During rollback, the release being rolled back can therefore continue accepting writes, despite the guide’s assurance that any failure leaves it stopped. Move each platform’s stop command to the beginning of its fail-fast block. Keep all archive checks before `DROP DATABASE`.

2. **The archive check reads the table of contents but does not validate the data needed for restore.** At `docs/deployment.md:765` and `docs/deployment.md:787`, `pg_restore --list` can succeed when a custom-format dump has an intact table of contents and a truncated table-data section. The next steps drop the current database and discover the damage during restore. Replace the listing check with a full archive read, for example `pg_restore --file=- < "$DUMP" > /dev/null`, using the corresponding native or Compose invocation. Add a targeted negative control that truncates a valid dump inside a data block and confirms the procedure exits before `DROP DATABASE`.

## Round-2 findings and fix brief

| Brief item and finding | Status | Evidence |
| --- | --- | --- |
| 1 · GPT I-1, rollback restart order | Resolved | Both restore blocks end after the verification query. `docs/deployment.md:398` and `docs/deployment.md:707` direct operators to switch the native generation or select the previous image and force-recreate the app only after verification succeeds. |
| 2 · GPT I-2, fail-fast restore | Partially resolved | Both blocks use `set -euo pipefail`, check readability before dropping the database, and stop on restore or query failure. The two preflight issues above remain. |
| 3 · GPT minor / Claude N-3, duplicate full check | Resolved | `.github/workflows/ci.yml` defines one `flake-check` job. Publication requires both that job and image verification in the same push run. The separate image workflow was removed. |
| 4 · Claude N-1, invalid proxy placeholder | Resolved | `docs/deployment.md:522` leaves the Compose input empty, and `docs/deployment.md:618` comments out the Quadlet setting. |
| 5 · Claude N-2, peer discovery | Resolved | `docs/deployment.md:191` directs operators to sign in through the proxy with trust empty, then query the newest session’s recorded IP. |
| Fix verification and report | Completed | The implementation report records quality and actionlint results and targeted restore and proxy checks. The orchestrator independently records a passing quality build for this head. |

## Round-1 findings and fix brief

| Brief item | Status | Evidence |
| --- | --- | --- |
| 1 · Restore ownership and stale schema objects | Resolved | Both restore blocks recreate the database with the application role as owner, restore with `--role`, and query application tables and migration history. The report records removal of a simulated later-migration table. |
| 2 · Quadlet healthcheck | Resolved | The app unit inherits the image probe. The recorded generator dry run confirms there is no app health-command override. |
| 3 · Quadlet first start | Resolved | The guide reloads the generator and starts the app service. The generated dependency starts the database, and `WantedBy` handles boot activation. |
| 4 · Existing Compose installations | Resolved | The upgrade procedure preserves existing database, OIDC, and VAPID credentials and maps both legacy scheduler settings. |
| 5 · Release publication gate | Resolved | The consolidated workflow retains tag/version matching, the main-ancestry check, and both same-run publication dependencies. Package-write permission remains confined to publication. |
| 6 · Container proxy peer | Resolved | The guide accounts for bridge and rootless forwarding and now gives an observable session value for identifying the immediate peer. |
| 7 · Registry visibility | Resolved | The deployment guide covers first-publication visibility and authenticated pulls for private packages. |
| 8 · Compose VAPID inputs | Resolved | The no-push instructions use the Compose inputs `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. |
| 9 · Native healthcheck bind settings | Resolved | The native probe example passes the configured `HOST` and `PORT` explicitly. |
| 10 · Review-file hygiene | Resolved | The prior review uses “file URIs.” The added-line scan across the PR found zero prohibited prefixes. |

## Verification

- Reviewed the delta from the recorded round-2 head `7fa437b` through `d868c42`. Traced both restore blocks through preflight failure, restore failure, verification, and release selection.
- Ran `actionlint` on the current workflows and `git diff --check origin/main...HEAD`. Both passed.
- The supplied evidence records CI as pending at push time. No tracked files were changed.

VERDICT: CHANGES_REQUESTED