# Review of PR #39 by GPT-6

## Summary

The release workflow passed its dry run on the reviewed commit, `9cc8a84`. The amd64 image built and passed Docker Compose verification, the full flake check passed, and GitHub skipped publication. The version manifests, API metadata, and changelog agree on `0.1.0`.

Changes are needed before operators follow the deployment guide. The native restore procedure can leave the application unable to access its own data, the Quadlet instructions can leave a deployment stopped or permanently unhealthy, and an existing Compose installation can lose database access during upgrade.

## BLOCKING

None.

## IMPORTANT

1. **The NixOS restore changes ownership of application objects.** `docs/deployment.md:624` runs `pg_restore --no-owner --no-acl` as the database administrator. Restored tables and sequences then belong to the administrator, while the service connects as its own database role. Owning the database does not grant that role access to another role’s tables. Also, `--clean` only removes objects represented in the archive, so objects introduced by a later migration can survive rollback. Restore into a fresh database owned by the application role, use `--role` to create application objects under that role, and verify an application query before restarting. Apply the fresh-database instruction to the Compose rollback as well.

2. **The Quadlet overrides the working image healthcheck with a shell command.** `docs/deployment.md:554` generates a string-valued `--health-cmd`. Podman executes this form through a shell, which the image intentionally omits. A working application therefore reports unhealthy. Remove the app unit’s `HealthCmd` and inherit the tested exec-form healthcheck from the image.

3. **The documented first-start command attempts to enable generated services.** `docs/deployment.md:572` uses `systemctl --user enable --now` on Quadlet-generated units. Systemd rejects enablement of generated units, so this command can fail before starting the application. The examples already include `WantedBy=default.target`, which Quadlet processes during generation. After `daemon-reload`, use `systemctl --user start brinketask.service` and check its status. Its declared dependency starts the database service.

4. **Existing Compose users lack a working migration path.** `docs/deployment.md:430` generates a fresh database password, while `docs/deployment.md:575` gives upgrade instructions that assume the new secret files already exist. PostgreSQL retains the old role password on an initialized named volume. Following the fresh-install instructions against that volume makes the app’s new database URL fail authentication. `compose.yaml:64` also silently changes the host variables for scheduler enablement and purge cadence. Add an upgrade step that preserves the existing database password, moves the existing OIDC and VAPID secrets into files, and maps the old scheduler and purge settings before recreating the app. Generating new credentials belongs in the fresh-install path.

5. **The release tag can publish before full CI passes for that commit.** `.github/workflows/image.yml:102` makes publication depend only on image verification. The tag’s flake check runs independently, and tag/version equality does not establish that the commit passed review on `main`. A matching tag can therefore update both the version tag and `latest` while the NixOS tests are failing. Gate the publish job on successful image verification and the full check for the same SHA, and verify that the release commit is reachable from protected `main`.

## MINOR

- `docs/deployment.md:456` and `docs/deployment.md:547` assume a host-local reverse proxy appears as a loopback peer inside the container. Port forwarding can present a bridge or rootless-network gateway instead, causing the app to ignore forwarded client addresses. Document how to identify and trust the actual immediate proxy peer for the selected network setup.
- `docs/deployment.md:444` uses server-side VAPID variable names in the Compose instructions. Name the `.env` inputs `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` so an operator disabling push clears the values Compose actually reads.
- `docs/deployment.md:642` assumes the native probe inherits the service’s bind settings. An administrator’s shell does not inherit systemd’s `HOST` or `PORT`. Show how to pass the configured values when invoking the probe against a non-default native deployment.
- `reviews/PR39-r1-claude.md:104` contains the literal file-URI prefix prohibited by the repository guide, in the sentence claiming the scan found none. Replace it with “file URI” and rerun the added-line scan.

## What I verified

- `git diff origin/main...HEAD`, the task brief, and the implementation report were checked against the release deliverables. The workflow pins actions by SHA, limits package-write permission to publication, checks tag/version equality, limits `latest` to stable version tags, and compares the published image’s local ID with the verified image ID.
- The amd64 image carries source, revision, and version labels. The license label is omitted as requested. The guide covers digest verification, native file credentials, Compose secrets and named storage, reverse-proxy headers, Pocket ID claims and scopes, VAPID setup, monitoring, backups, and the two-week notification metric. The changelog covers all three requested phases.
- `gh pr view 39 --json headRefOid` matched `git rev-parse HEAD`. `gh pr checks 39` reported **pass** for the image build and verification and **pass** for the full flake check, including the extended native deployment test. Publication was **skipped**. The report records a local Podman Compose run, and the successful PR job exercised Docker Compose. I did not repeat either smoke run or the full suite.
- A foreground `quadlet -user -dryrun` against the four unit examples generated the string-valued health command described above. No services or containers were started.
- `actionlint .github/workflows/*.yml`, `bash -n dev/compose-smoke.sh`, and `git diff --check origin/main...HEAD` passed. The added-line path scan found the review-document issue above. `git tag --points-at HEAD` returned no tag. I made no tracked changes.

VERDICT: CHANGES_REQUESTED