# Deployment guide rehearsal report

Task: follow `docs/deployment.md` from scratch as a new operator would (NixOS path, Docker Compose,
Podman Compose), fix every gap, and add an *Automated backups* section with a tested restore.
Branch `docs/deploy-rehearsal` from `origin/main`.

## Gaps found and fixed

| # | Path | What the guide said | What happened | Fix |
| --- | --- | --- | --- | --- |
| 1 | Compose restore | The Compose restore block (`bash <<'EOF' ... docker compose exec -T db psql ... DROP/CREATE ...`) | `docker compose exec -T` forwards stdin, so it **consumed the rest of the heredoc script**: the database was dropped and recreated empty, the `pg_restore` and verification lines never ran, and the block exited `0`. Reproduced with Docker Compose; the same pattern applies to Podman. A rollback following the guide would have silently destroyed all data. | Added `< /dev/null` to both `psql` calls with an explanatory comment. Verified with Docker Compose and Podman Compose: counts print and data is back. |
| 2 | NixOS | Example uses `enableACME = true` | Evaluation fails: *"You must accept the CA's terms of service ... `security.acme.acceptTerms`"*; `security.acme.defaults.email` is also required. | Added `security.acme` to the example and to the prerequisites; the VM test copy includes it. |
| 3 | NixOS / Compose | "Paste ... generated VAPID private key"; generator prints `BRINKETASK_VAPID_PRIVATE_KEY=<key>` | Pasting the printed `KEY=value` line into the secret file makes the app exit with `BRINKETASK_VAPID_PRIVATE_KEY: must be an unpadded base64url-encoded 32-byte P-256 private key` and the container restart-loops. | Documented that files hold only the value, and which value goes where (public key to config/`.env`, private key to the secret file). |
| 4 | NixOS | Secret files were only shown as sops-nix paths under `/run/secrets` | No instructions for hosts without sops-nix/agenix; `/run` is a tmpfs (empty after reboot), and the files must exist before the first `nixos-rebuild switch`. | New "Before you start" section: commands creating root-owned `0400` files in `/var/lib/brinketask-secrets` (tested: perms and `LoadCredential` read under `DynamicUser` + `PrivateUsers`). |
| 5 | NixOS | VAPID commands need `node` or `openssl` | NixOS hosts rarely have Node.js. | Hint: `nix shell nixpkgs#nodejs` / `nix shell nixpkgs#openssl`. |
| 6 | NixOS | "PostgreSQL 18 is the tested target"; `createLocally` | The module does not set a package: PostgreSQL 17 on `stateVersion` 25.11, 16 on 24.11, ... | Added a PostgreSQL-version note (18 from `26.11`; do not switch major versions of an existing cluster without dump/restore). The VM test asserts PostgreSQL 18. |
| 7 | NixOS / images | `brinketask.url = ".../v0.1.0"`, `ghcr.io/brusapa/brinketask:v0.1.0` | No `v0.1.0` tag or published image exists yet (`git ls-remote --tags` is empty). | Notes: use `github:brusapa/brinketask` (main) until the first tag, and build/load the image locally. |
| 8 | Compose | `docker compose up -d` | On Debian with the distribution `docker.io` package, `docker compose` is not a command. | New *Prerequisites* list (Compose v2 plugin packages, Podman provider selection). |
| 9 | Podman | `podman compose up -d` | `podman compose` delegates to `docker-compose` when installed (needs the Podman API socket: `failed to connect to the docker API at unix:///run/user/.../podman.sock`), otherwise to `podman-compose`. | Documented provider selection and `PODMAN_COMPOSE_PROVIDER`. |
| 10 | Compose | `curl http://127.0.0.1:8080/healthz` | Port 8080 can be taken; `BRINKETASK_HOST_PORT` exists in `compose.yaml` but was undocumented. | Documented the variable. |
| 11 | Compose | Local build: "`podman load < result`, producing local tag `brinketask:dev`" | Podman stores it as `localhost/brinketask:dev`; no instruction how to point `.env` at it. | Added load commands and `BRINKETASK_IMAGE=brinketask:dev` (the unqualified name resolves to the local image under Podman; verified). Note: `podman load` re-tagged the shared dev pod image tag `brinketask:dev`, so the rehearsal used a separate tag and restored the old tag. |
| 12 | Compose | Start-up verification: only `curl` | A host `nftables` ruleset with a default-drop `forward` policy blocks container-to-container traffic on the Docker bridge (`write CONNECT_TIMEOUT db:5432`); the app restart-loops with no hint in the guide. | Added "app restarts in a loop" troubleshooting and a host-firewall note. |
| 13 | Backups | Manual dump `> brinketask-...dump` | The dump file is created with the caller's umask (`0664`: world-readable user data). | Dump commands run in `(umask 077; ...)`. |
| 14 | Backups | "Back up all three" list | Did not state why VAPID keys matter operationally, where each item lives per deployment, or the Compose `.env`/`compose.yaml`. | New *What to back up* table. |
| 15 | Backups | "Schedule automated `pg_dump` backups" (checklist item 10) | No instructions at all. | New *Automated backups* section (see below) and checklist link. |

## Automated backups (new) and what was tested

- **NixOS:** `services.postgresqlBackup` (`databases`, `compression`, `compressionLevel`, `startAt`,
  `location`), plus an `OnSuccess=` unit that copies each dump with a timestamped name to another host
  (`rsync` over SSH with a dedicated key and pinned `programs.ssh.knownHosts`). The NixOS module keeps
  only `brinketask.sql.gz` and `brinketask.prev.sql.gz`, which is why the off-host copy is timestamped.
  Tested in the VM test across two VMs: unit runs, file is `postgres:postgres 0600`, gzip is intact,
  copy appears on the second VM and contains the data.
- **Compose / Podman:** `/usr/local/bin/brinketask-backup.sh` (dump, full-archive verification,
  atomic rename, retention, trap cleaning partial files) plus a systemd service/timer. Rehearsed by hand with
  Docker (system units, run via `systemctl start`) and rootless Podman Compose (user units with linger):
  both produced a valid `-Fc` dump that restored correctly. The timer firing itself was not waited for
  (next elapse checked with `systemctl list-timers`).
- **Restore:** the `pg_restore` procedure (NixOS, Compose) and a new `psql` procedure for the
  `services.postgresqlBackup` plain SQL dump (`pg_dump -C`). In the VM test the guide's blocks are
  extracted from `docs/deployment.md` and executed: create data, dump, add a row, drop/recreate/restore,
  assert the extra row is gone, data present, tables owned by `brinketask`, app starts, `/healthz` 200,
  migration count unchanged; then delete all tasks, restore from the SQL dump, assert data back.

## Verification commands and results

| Command | Result |
| --- | --- |
| `nix build .#checks.x86_64-linux.nixos-guide -L` | PASS (final run; earlier runs failed on test-script bugs only: unused import, missing file staging, SIGPIPE in `zcat \| grep -q`, `systemd-run` PATH) |
| `nix build .#image` ; `docker load` / `podman load` | PASS |
| Docker Compose fresh install (file secrets, VAPID via the guide's Node.js command), `/healthz` `200`, `/livez` `200`, `/api/v1/meta` `200`, 10 migrations applied | PASS (after fixing gaps 3 and 12 on this host) |
| Docker Compose: guide dump block, restore block (original), restore block (fixed) | original: silent no-op (gap 1); fixed: PASS |
| Docker system units: `systemd-analyze verify`, `systemctl start brinketask-backup.service`, timer listed | PASS |
| Podman Compose (`podman-compose` 1.3.0 provider): install, health, dump, restore, user service + timer | PASS |
| Teardown: `compose down -v`, volumes/networks/images/secret dirs/units removed | done; shared test pod untouched (verified `podman ps`, volumes) |
| `nix fmt -- --fail-on-change` | PASS (0 files changed) |
| `nix flake check --no-write-lock-file -L` (quality, nixos, nixos-login, nixos-guide, module-eval, format, shellcheck, actionlint, brinketask) | PASS (`all checks passed!`) |
| `git diff --check`; grep of the diff for private RFC 1918 prefixes, `/home/`, `file://`, hostnames | clean |

## Review fixes (r1, `reviews/PR51-r1-gemini.md`)

| Finding | Fix | Verified by |
| --- | --- | --- |
| IMPORTANT 1: plain-SQL restore failed with `Permission denied` on a `0600` dump copied back from the backup host | `sudo gzip -t "$DUMP"` and `sudo zcat "$DUMP" \| sudo -u postgres psql ...`; prose says any root-readable path works without moving or `chown` | VM test fetches the off-host copy back as `root:root 0600` under `/root/offsite-restore/` (asserts `postgres` cannot read it) and restores from it. Negative control: reverting to `sudo -u postgres gzip -t` fails the test (`Permission denied`). |
| IMPORTANT 2: `compose-dump.sh` / `compose-restore.sh` extracted but never run | New subtest runs `compose-backup.sh`, `compose-dump.sh`, and `compose-restore.sh` against a stub `docker` whose `exec -T` drains stdin and logs each call with its stdin source and size; asserts the exact five-call restore sequence with `stdin=/dev/null` on both `psql` calls, plus a built-in negative control (no `{ ... }`, no `< /dev/null`) that reproduces gap 1 (only three calls, block exits `0`) | Negative control: removing `< /dev/null` from the `DROP/CREATE` call in the guide fails the test (`stdin=pipe:[...]`). |
| IMPORTANT 3: brittle fence regex in `extract-guide-blocks.py` | Line-by-line state machine (opening fence `` ^( *)(`{3,})([^`]*)$ ``, closing fence of at least the same length with optional trailing whitespace, `textwrap.dedent`, unterminated block is an error); `--self-test` (hyphenated/uppercase info strings, trailing whitespace, indented list blocks, nested longer fence) runs before every extraction | Self-test passes; extraction of the unchanged guide was byte-identical to the old extractor. |
| IMPORTANT 4: literal private-network prefix in this report | Replaced with "private RFC 1918 prefixes" | Grep of `git diff main...HEAD` for RFC 1918 prefixes, `/home/`, `file://`, user and host names: clean. |
| MINOR 1: implicit rsync/ssh behavior | `rsync --chmod=F600`, `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes`; prose: the job never deletes or overwrites remote files, optional `restrict,command="rrsync -wo <dir>"` | VM test asserts the off-host copy is `backup 600`. The `rrsync` restriction is documented as optional and was **not** rehearsed. |
| MINOR 2: unquoted `$compose` and relative backup dir | `read -r -a compose` + `"${compose[@]}"`; `BRINKETASK_BACKUP_DIR` resolved with `realpath -m` before `cd` | VM test runs the script from another directory with a relative `BRINKETASK_BACKUP_DIR`; dump lands there, mode `600`, no `.tmp` left. |
| MINOR 3: "Both blocks" wording; heredoc stdin | "All three restore blocks"; every restore body wrapped in `{ ... }` (and the Compose `< /dev/null` kept as a second guard) | `bash -n` and ShellCheck on the extracted blocks and on the heredoc bodies; all VM restore subtests pass. |
| MINOR 4: missing assertions | Mode `600` on the manual NixOS dump, the Compose dumps, and the off-host copy; positive `database migrations up to date` journal line before the leak scan; VAPID private key checked by decoded length `32` and canonical unpadded base64url round-trip | `nixos-guide` VM test. The hand-copied section 4 NixOS configuration in `nixos-guide.nix` remains a copy (drift risk noted by the review; not addressed in this round). |

Commands for this round:

| Command | Result |
| --- | --- |
| `python3 -I nix/tests/extract-guide-blocks.py --self-test` | PASS |
| `shellcheck --shell=bash` on every extracted `.sh` block and the three restore heredoc bodies | clean except intentional `SC2024` (`sudo` does not affect redirects: the operator's shell opens the dump file) on `nixos-dump.sh` and the NixOS custom-format restore body |
| `nix eval --raw .#checks.x86_64-linux.nixos-guide.drvPath` | PASS |
| `nix build --no-link .#checks.x86_64-linux.nixos-guide -L` | PASS; both negative controls above FAIL as expected |
| `nix fmt -- --fail-on-change`; `prettier --check` on changed Markdown; `git diff --check` | PASS |

## Not rehearsed

- **ACME / real TLS and a real Pocket ID login:** the VM uses a self-signed certificate and a static
  OIDC discovery stub for `id.example.com` (the full login is covered by `nixos-login`).
- **sops-nix / agenix:** replaced by a stub that creates the same root-owned `0400` files; the guide's
  flake wrapper (`inputs`, `nixosSystem`) was only evaluated with a local override, where sops-nix
  asserted for a missing key source (operator-specific configuration).
- **Podman Quadlet units:** not run (they bind `127.0.0.1:8080`, which the shared test pod uses).
- **Published GHCR image / digest verification (`skopeo`, `buildx imagetools`):** no release exists yet.
- **`TRUST_PROXY` discovery on Docker/Podman bridges and rootless forwarders**, and Caddy/nginx in front
  of the containers.
- **Upgrade and rollback flows** (`nixos-rebuild switch --rollback`, `--force-recreate`): only the restore
  halves were run.
- **`rrsync` write-only restriction** of the off-host key (documented as optional).
- **Waiting for a timer to fire** at its scheduled time, and pulling dumps from a real remote host
  (the VM test pushes to a second VM).
- **Web Push delivery and OIDC login with the Compose stacks** (no reachable identity provider on the rehearsal hosts).
