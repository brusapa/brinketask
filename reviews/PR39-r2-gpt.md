# Review round 2 of PR #39 by GPT-6

## New findings

### IMPORTANT

1. **The rollback instructions restart the release being rolled back.** `docs/deployment.md:744` and `docs/deployment.md:758` start the currently installed service or container immediately after restoring the old database. Both rollback procedures refer operators to these commands. With automatic migrations enabled, the newer binary can reapply the migration before the operator switches releases. On Compose, `docker compose start app` also reuses the existing container even after `BRINKETASK_IMAGE` changes. End the shared restore procedure with the application stopped. For rollback, switch to the previous NixOS generation or select the previous image and run `docker compose up -d --force-recreate app` only after verification succeeds.

2. **A failed restore or verification does not stop the restart command.** `docs/deployment.md:736` and `docs/deployment.md:748` drop the current database before the restore command opens the named archive. If the archive is missing or unreadable, a pasted command block continues through the failed verification and starts the app against an empty database. `ON_ERROR_STOP` and `--exit-on-error` affect their individual processes. Check archive readability before dropping the database and run each platform’s procedure in a fail-fast shell block so any failure leaves the application stopped.

### MINOR

- **Every push to `main` now runs the full flake check twice.** `.github/workflows/image.yml:111` schedules the new release gate on `main`, where `.github/workflows/ci.yml:6` already schedules the same check. Keep one full check per push by consolidating publication and verification into a workflow dependency graph that lets the `edge` publish depend on the existing main check. Preserve the same-commit gate for release tags.

## Round-1 findings and fix brief

| Brief item and previous finding | Status | Evidence |
| --- | --- | --- |
| 1 · GPT important 1, restore ownership and rollback | **Partially resolved** | `docs/deployment.md:736–757` recreates the database with the application role as owner, restores with `--role`, and queries application tables and migration history. The report records a PostgreSQL restore that removed a simulated later-migration table. The two restart issues above remain. |
| 2 · Claude important 1 / GPT important 2, Quadlet healthcheck | **Resolved** | The app unit in `docs/deployment.md:615` inherits the image probe. The report records a four-unit generator dry run with no health-command override on the app service. |
| 3 · GPT important 3, Quadlet first start | **Resolved** | `docs/deployment.md:629–637` reloads the generator, starts the app, and checks both services. The generated dependency starts the database and `WantedBy` handles boot activation. |
| 4 · GPT important 4, existing Compose installations | **Resolved** | `docs/deployment.md:648–676` preserves the existing database password, OIDC secret, and VAPID key, maps both legacy scheduler settings, and recreates both services. The mappings match the old and new Compose manifests. |
| 5 · GPT important 5 / Claude release-gate finding | **Resolved** | `.github/workflows/image.yml:63–73` fetches main history and checks tag ancestry. Publication requires image verification and a full check for the same push. Package-write permission remains confined to publication. |
| 6 · Claude / GPT container proxy finding | **Resolved** | `docs/deployment.md:166–198` distinguishes native, bridge, rootless-forwarder, and same-network proxy peers and explains how to identify the address to trust. |
| 7 · Claude registry visibility finding | **Resolved** | `docs/deployment.md:416–431` documents first-publish visibility, the public-package setting, and authenticated pulls. |
| 8 · Claude / GPT Compose VAPID names | **Resolved** | `docs/deployment.md:497–498` names `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`, matching the Compose inputs. |
| 9 · Claude / GPT native health probe | **Resolved** | `docs/deployment.md:774–781` explains the admin-shell defaults and passes both `HOST` and `PORT` explicitly. |
| 10 · GPT review-file hygiene | **Resolved** | `reviews/PR39-r1-claude.md:104` now says “file URIs.” The added-line scan across the PR returned no matches for the prohibited prefix. |

## Verification

- Reviewed the five changed files from `92e6679`, the last round-1 review commit, through `7fa437b`. Traced the revised rollback steps against startup migration behavior.
- Ran `actionlint` on both workflows and `git diff --check origin/main...HEAD`. Both passed.
- The orchestrator recorded a passing quality build. The updated implementation report records passing actionlint, Quadlet generation, and PostgreSQL restore checks. At review time, the PR image verification and full flake check were pending. I did not repeat the full suite, smoke, or end-to-end runs. No tracked files were changed.

VERDICT: CHANGES_REQUESTED