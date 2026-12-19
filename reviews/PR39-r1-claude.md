# Review of PR #39 by Claude Opus 5.5

## Summary

This PR prepares the first release (0.1.0). It adds:

- a Nix-built OCI image published to GHCR from a new `image.yml` workflow;
- a shell-less `--healthcheck` probe plus OCI labels;
- `compose.yaml` switched to file secrets, with a Docker/Podman compose smoke script;
- a version bump with a sync test, `CHANGELOG.md`, and a much expanded `docs/deployment.md`.

Most of the release-safety work is good:

- **Permissions:** `packages: write` is granted only in the `publish` job, and the workflow default is `contents: read`.
- **Pinned actions:** every action is pinned to a commit SHA.
- **Tag check:** the git tag must equal `v<package.json version>`, and `latest` is only pushed for strict `vX.Y.Z` tags.
- **No script injection:** refs and the token reach the scripts only through `env:`.
- **Login:** `docker login` reads the token from stdin, and the publish job logs out on exit.
- **Same image published:** before pushing, the publish job checks that the image ID matches the one that was verified.
- **Dry run on PRs:** pull requests build and verify the image but skip publishing.
- **No tag created:** the PR does not create a tag.
- **Version sync:** one version flows from `package.json` into Nix, and a test keeps the manifests in sync.
- **NixOS test additions:** the `meta` version, healthcheck exit 0 when healthy and 1 during a DB outage, and a check that the service does not listen on all interfaces.

One problem stops approval: the Podman Quadlet example in the guide brings back the shell dependency that the image deliberately removed.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **The Quadlet `HealthCmd` needs `/bin/sh`, so the documented unit is always unhealthy** — `docs/deployment.md:554`
   - **Problem:** `HealthCmd=/bin/brinketask --healthcheck` is a plain string. Quadlet passes it to Podman as `--health-cmd`, and Podman turns a plain string into `CMD-SHELL`, which runs through `/bin/sh -c`. The image has no shell. I checked this on Podman 5.4.2:
     - `podman create --health-cmd '/bin/brinketask --healthcheck' …` gives `Healthcheck.Test = ["CMD-SHELL","/bin/brinketask --healthcheck"]`.
     - The JSON form gives `["CMD","/bin/brinketask","--healthcheck"]`.
   - **Impact:** every probe fails, so a container that is actually working is reported `unhealthy`. This contradicts the guide's claim that the healthcheck runs without a shell. `compose-smoke.sh` doesn't catch it because it only tests `compose.yaml`, which uses the healthcheck built into the image.
   - **Fix:** either delete the `HealthCmd`/`Health*` lines and rely on the image's built-in `HEALTHCHECK`, or write the command in exec form: `HealthCmd=["/bin/brinketask","--healthcheck"]`. Ideally, also have `compose-smoke.sh` (or a doc test) check the Quadlet snippet, or at least that no `HealthCmd=` without `[` appears in the docs.

### MINOR

2. **`TRUST_PROXY=127.0.0.1` is wrong for the container recipes** — `docs/deployment.md:456`, `docs/deployment.md:547` (passed through by `compose.yaml:57`)
   - **Problem:** with Docker's port publishing (docker-proxy or DNAT) or rootless Podman port forwarding, the app inside the container sees connections coming from the bridge gateway or a netns address, not `127.0.0.1`. So `X-Forwarded-For` is never trusted, and every session records the proxy's IP as the client IP.
   - **Impact:** it fails safe, since the header is ignored rather than wrongly trusted, but the guide is inaccurate.
   - **Fix:** say that in containers the trusted peer is the compose network gateway or subnet, and show how to find it (`docker network inspect brinketask_default`). Or have the proxy reach the app over the compose network.

3. **A release can be published without the full test suite passing** — `.github/workflows/image.yml:100-106`
   - **Problem:** `publish` depends only on `build-and-verify` (the image build plus the compose smoke). It does not wait for `ci.yml`'s `nix flake check` (unit/integration tests, NixOS VM tests), and it doesn't check that the tagged commit is on `main`.
   - **Impact:** a `v*` tag pushed on an unreviewed commit, or one whose flake check fails, would still publish `vX.Y.Z` and `latest`. The planned process (tag only after green CI on main) reduces the risk, but the workflow doesn't enforce it.
   - **Fix:** either add a check that the commit is on main (`git merge-base --is-ancestor "$GITHUB_SHA" origin/main` after fetching main), or move publishing into `ci.yml` behind `needs: flake-check`. Optionally, protect `v*` tags with a repository ruleset.

4. **GHCR package visibility isn't documented** — `docs/deployment.md` §5 / §7
   - **Problem:** a container package published to GHCR for the first time is private by default.
   - **Impact:** an unauthenticated `docker compose pull` of `ghcr.io/brusapa/brinketask:v0.1.0` will fail until the package is made public, which affects step 5 of the first-run checklist.
   - **Fix:** add a release step ("after the first publish, set the package visibility to public and link it to the repo"), or document `docker login ghcr.io` for private pulls.

5. **Variable names in the no-Web-Push note are wrong** — `docs/deployment.md:443-444`
   - **Problem:** the note says to leave `BRINKETASK_VAPID_PUBLIC_KEY`/`BRINKETASK_VAPID_SUBJECT` empty. For compose, the variables that matter are the `.env` names `VAPID_PUBLIC_KEY`/`VAPID_SUBJECT` (`compose.yaml` maps them).
   - **Fix:** use the `.env` names.

6. **The NixOS healthcheck note doesn't mention `HOST`/`PORT`** — `docs/deployment.md:642`
   - **Problem:** when run from an admin shell on NixOS, `brinketask --healthcheck` reads `HOST`/`PORT` from the caller's environment and defaults to `127.0.0.1:8080`.
   - **Impact:** it probes the wrong address if `services.brinketask.host`/`port` differ, for example a private-interface bind like the one the guide itself suggests.
   - **Fix:** document `HOST=… PORT=… brinketask --healthcheck` (as the NixOS test does).

## Acceptance criteria check

| Criterion | Status |
| --- | --- |
| GHCR image from Actions, built with Nix, `vX.Y.Z` + `latest` (+ `edge`) | ✅ |
| Least privilege, pinned actions | ✅ |
| OCI labels: source/revision/version; license label omitted | ✅ |
| amd64 image; multi-arch deferred with a reason | ✅ |
| Digest verification documented | ✅ |
| Nothing pushed from the dev host | ✅ |
| Version 0.1.0, Keep a Changelog `CHANGELOG.md`, version in `/api/v1/meta` from `version.ts` | ✅ |
| No tag created by the PR | ✅ |
| Guide: NixOS (flake input, createLocally, `*_FILE`/LoadCredential with a sops-nix example, TRUST_PROXY, firewall, upgrade/rollback) | ✅ |
| Guide: compose (Postgres 18, healthchecks, named volume, file secrets, no secrets in compose) | ✅ |
| Guide: Quadlet example | ⚠️ the healthcheck is broken (#1) |
| Guide: reverse proxy (headers, no WebSocket, HTTPS public URL, Caddy and nginx) | ✅ (#2 is a container-specific inaccuracy) |
| Guide: Pocket ID client, group, and scopes | ✅ |
| Guide: VAPID keys via Node/OpenSSL with no npm dependency; `mailto:` subject; why HTTPS | ✅ |
| Guide: backups (DB + VAPID + secrets), health endpoints, logs, notification report | ✅ |
| Guide: first-run checklist | ✅ |
| `nixosTest` extended (createLocally, file secrets, `/healthz`) | ✅ |
| Compose recipe smoke-tested with Docker AND Podman | ✅ — CI runs Docker; the report pastes local Podman Compose output and Docker output in shared-netns mode, with the host's bridge-forwarding limitation explained |
| actionlint | ✅ — it is a flake check, and I ran it locally |
| PR dry-run (build without push) | ✅ by design; PR CI was still pending when I reviewed |
| `pnpm` checks and `nix flake check` | the evidence file reports `quality` and `actionlint` green; I did not run the full suite, per the verification policy |
| No secrets, private IPs, or absolute paths | ✅ — the diff grep was clean; only RFC 5737 and `example.com` placeholders |

## What I verified

- `git diff origin/main...HEAD`: read all of the workflow, Nix, healthcheck, `main.ts`, compose, smoke script, guide, changelog, and report changes.
- `apps/server/src/config.ts`: an empty `*_FILE` secret is treated as unset, and only one trailing newline is stripped. That confirms the compose "empty file disables OIDC/Web Push" behaviour and the `printf '%s\n'` secret files work.
- `podman create --health-cmd '/bin/brinketask --healthcheck' …` followed by `podman inspect`: `["CMD-SHELL", …]`. With the JSON-array form: `["CMD","/bin/brinketask","--healthcheck"]`. Both throwaway containers were removed. This confirms finding #1.
- `pnpm --filter @brinketask/server exec vitest run src/healthcheck.test.ts src/config.test.ts`: 2 files, 29 tests passed.
- `pnpm --filter @brinketask/core exec vitest run src/version.test.ts`: 1 test passed.
- `actionlint .github/workflows/*.yml`: no findings. `shellcheck dev/compose-smoke.sh`: no findings.
- `git diff --check origin/main...HEAD`: clean.
- Diff grep for private IPs, home paths, file URIs, and emails: no hits.
- `gh pr checks 39`: "OCI Image build & verify" and "nix flake check" were both pending, so I couldn't confirm the dry-run result.

VERDICT: CHANGES_REQUESTED
