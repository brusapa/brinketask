# Review of PR #4 by GPT-6

Both consecutive smoke runs passed against the pinned Pocket ID v3 image, and CI is green. The pod, loopback bindings, seed data, and stop/start persistence behaved as specified. I’m requesting changes because seeding exposes a client credential in process arguments, and startup can replace an encryption key while its database still exists.

## BLOCKING

None.

## IMPORTANT

- **`dev/testenv/seed.sh:127` and `dev/testenv/lib.sh:110` — The full OIDC client secret enters process arguments.** Every seed run passes it to `jq --arg`, and initial provisioning also passes the secret-bearing JSON to `curl --data-binary`. On a shared host, another local account with process-list visibility can read those arguments despite the private state directory. Have `jq` read the secret directly from its file and pass the request body to curl through standard input or a private file. Apply the same treatment to the stale-secret comparison at `dev/testenv/seed.sh:136`.
- **`dev/testenv/up.sh:44` — Losing one secret bypasses the state-loss guard.** The volume check runs only when the entire state directory is absent. If the Pocket ID encryption-key file alone is missing or empty, `up.sh` generates a replacement, rewrites the environment file, and recreates Pocket ID against data encrypted with the old key. Losing the database password similarly leaves the app unable to authenticate. Validate the required secrets for each existing volume before generating secrets or rewriting files. On failure, identify the missing file so the operator can restore it or explicitly reset.

## MINOR

- **`dev/testenv/up.sh:127` — The image cache can select the wrong app build.** The cache checks the Nix archive path and whether the mutable development tag exists. If another checkout loads a different image under that tag, this checkout skips loading its own archive and starts the other build. Record the loaded image ID alongside the archive path and verify both before skipping the load.
- **`tasks/P0-T2-test-env.REPORT.md:118` — Six log lines contain trailing whitespace.** Trim the affected lines so `git diff --check origin/main...HEAD` passes.

## What I verified

- `dev/testenv/smoke.sh` passed twice consecutively. Both runs exercised the rootless pod, both app health endpoints, the discovery issuer, exact user and group membership, token claim previews, the confidential PKCE client and redirect URI, valid and invalid client authentication, one-time link generation, private file modes, and second-seed idempotency. Both published ports had only IPv4 loopback listeners. The report contains both requested logs.
- `dev/testenv/up.sh` on the running pod preserved container IDs. `dev/testenv/status.sh` reported healthy. After `down.sh` and `up.sh --skip-build`, `seed.sh --no-links` found the existing records. `reset.sh` without confirmation exited 2. A final `reset.sh --yes` removed the environment.
- `nix flake check` passed locally with cached results. `nix develop -c shellcheck -x dev/testenv/*.sh` passed, and `gh pr checks 4` confirmed the flake check passed in CI.
- `git check-ignore`, `git ls-files`, and `git grep` confirmed generated state is ignored, no state files are tracked, and none of the four generated secrets occur in the tracked tree. I reviewed the diff for host-specific identifiers, Docker invocations, and firewall changes. The working tree was clean after teardown.
- I checked the README’s prerequisites, lifecycle commands, API endpoint table, tunnel instructions, and passkey procedure against the scripts and report. Browser passkey registration through an SSH tunnel was not independently exercised.

VERDICT: CHANGES_REQUESTED