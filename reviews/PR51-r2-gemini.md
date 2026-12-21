# Review round 2 of PR #51 by Gemini

## Summary

All four **IMPORTANT** findings and all four **MINOR** findings from round 1 (and every item in the fix brief) are resolved cleanly across four focused commits (`8067225`, `027528f`, `31287bf`, `e89a00e`). No regressions or new issues were found in the new changes.

---

## Round 1 Findings & Fix Brief Status

| Item | Status | Evidence |
| --- | --- | --- |
| **IMPORTANT 1** (Brief #1): Off-host plain-SQL restore `Permission denied` on `0600` dumps | **Resolved** | `docs/deployment.md:1096-1122` switches the plain-SQL restore block to `sudo gzip -t "$DUMP"` and `sudo zcat "$DUMP" \| sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q` and updates the prose to explain that any root-readable path works without moving or `chown`ing. `nix/tests/extract-guide-blocks.py:22` updates the selector to `sudo zcat "$DUMP"`. `nix/tests/nixos-guide.nix:494-523` fetches the off-host copy back as `root 600` in a `0700` directory, asserts `sudo -u postgres test -r` fails, and restores successfully from both the local and off-host copies. |
| **IMPORTANT 2** (Brief #2): `compose-dump.sh` and `compose-restore.sh` extracted but never verified | **Resolved** | `nix/tests/nixos-guide.nix:79-95,424-478` adds `dockerStub` (logs every call and drains stdin on `exec -T` while recording stdin source and byte count), stages and syntax-checks (`bash -n`) both scripts, runs `compose-backup.sh`, `compose-dump.sh`, and `compose-restore.sh`, asserts the exact five-call restore sequence (`stop app`, `pg_restore --file=-`, `DROP/CREATE DATABASE`, `pg_restore -d brinketask`, verification counts) with `[stdin=/dev/null bytes=0]` on both `psql` calls, and includes an in-test negative control (stripping `{ ... }` and `< /dev/null`) reproducing Gap #1 (only 3 calls execute, block exits `0`). |
| **IMPORTANT 3** (Brief #3): Brittle fence regex in `extract-guide-blocks.py` | **Resolved** | `nix/tests/extract-guide-blocks.py:36-99` replaces `re.findall` with a line-based state machine (`OPEN_FENCE` / `CLOSE_FENCE`), respects backtick fence length and trailing whitespace, uses `textwrap.dedent`, rejects unterminated fences, and adds `--self-test` (hyphenated/uppercase info strings, trailing whitespace, inline triple backticks, indented list blocks, nested fences, unterminated fence). `nix/tests/nixos-guide.nix:44` runs `--self-test` before extraction. |
| **IMPORTANT 4** (Brief #4): Literal private-network prefix in rehearsal report | **Resolved** | `tasks/DEPLOY-REHEARSAL.REPORT.md:59` replaces the literal prefix with `private RFC 1918 prefixes`. Full PR diff grep is clean. |
| **MINOR 1** (Brief #7): Explicit `rsync`/`ssh` flags and remote delete rights | **Resolved** | `docs/deployment.md:965-984` adds `rsync --chmod=F600` and `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes`, clarifies that the copy job never deletes or overwrites remote files while a plain `authorized_keys` entry still grants a shell, and documents optional `restrict,command="rrsync -wo /srv/backups/brinketask"` (also listed under *Not rehearsed* in `tasks/DEPLOY-REHEARSAL.REPORT.md:97`). |
| **MINOR 2** (Brief #8): Unquoted `$compose` and relative `backup_dir` in `compose-backup.sh` | **Resolved** | `docs/deployment.md:994-1007` uses `read -r -a compose` with `"${compose[@]}"` and resolves `backup_dir="$(realpath -m -- "$backup_dir")"` before `cd "$compose_dir"`. Exercised with a relative `BRINKETASK_BACKUP_DIR` from another working directory in `nix/tests/nixos-guide.nix:434-445`. |
| **MINOR 3** (Brief #5): Stale "Both blocks" wording and heredoc stdin hardening | **Resolved** | `docs/deployment.md:1067-1150` wraps all three `bash <<'EOF'` restore bodies in `{ ... }` (keeping `< /dev/null` on the Compose `psql` calls as a second guard) and updates the follow-up sentence to `All three restore blocks intentionally leave BrinkeTask **stopped**.` |
| **MINOR 4** (Brief #6): Tighten assertions in `nixos-guide.nix` | **Resolved** | `nix/tests/nixos-guide.nix:351-361,383,439,450,492,501,527` asserts mode `600` on `nixos-dump.sh`, Compose dumps, off-host copy, and fetched-back off-host copy; asserts a positive `database migrations up to date` journal line (matching `apps/server/src/db/migrate.ts:26`) before the secret leak scan; and validates VAPID private keys by decoded length `=== 32` and canonical unpadded base64url round-trip (matching `apps/server/src/config.ts`). The section 4 NixOS copy drift note was intentionally left out of scope for this round and recorded in `tasks/DEPLOY-REHEARSAL.REPORT.md:72`. |

---

## New Findings (commits `5e44495..HEAD`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None.

---

## What I Verified

- Reviewed `git log --stat 5e44495..HEAD` and full `git diff 5e44495..HEAD` across `docs/deployment.md`, `nix/tests/extract-guide-blocks.py`, `nix/tests/nixos-guide.nix`, and `tasks/DEPLOY-REHEARSAL.REPORT.md`.
- `python3 -I nix/tests/extract-guide-blocks.py --self-test` and extraction against `docs/deployment.md` — passed; all 13 blocks extracted cleanly.
- `bash -n` and `shellcheck --shell=bash` (via `nix develop`) on all extracted `.sh` blocks and all three restore heredoc bodies — passed with zero unexpected warnings (only intentional `SC2024` on `nixos-dump.sh` and the `nixos-restore.sh` body where the caller's shell opens the redirect).
- Local Python simulation of the new Compose `dockerStub` subtest in `nix/tests/nixos-guide.nix` against the extracted `compose-backup.sh`, `compose-dump.sh`, and `compose-restore.sh` — passed all assertions, confirmed removing `< /dev/null` alone fails the `stdin=/dev/null` check (`stdin=pipe:[...]`), and confirmed removing both `{ ... }` and `< /dev/null` reproduces Gap #1 (3 calls executed, `bytes=518`, exit `0`).
- Local `rsync --chmod=F600` check from a `0644` file under `umask 000` and `umask 022` — confirmed destination mode is `600` and that `--chmod=F600` is applied sender-side without passing a restricted `--chmod` flag to the remote `rsync --server` (compatible with `rrsync -wo`).
- Cross-checked VAPID private/public key validation in `nix/tests/nixos-guide.nix:351-361` against `apps/server/src/config.ts` and the positive journal log line in `nix/tests/nixos-guide.nix:527` against `apps/server/src/db/migrate.ts:26` — both match.
- `nix eval --raw .#checks.x86_64-linux.nixos-guide.drvPath` — evaluated cleanly.
- `nixfmt --check nix/tests/nixos-guide.nix flake.nix` and `prettier --check docs/deployment.md tasks/DEPLOY-REHEARSAL.REPORT.md` — passed.
- `git diff --check origin/main...HEAD` and diff privacy grep (RFC 1918 prefixes, `/home/`, `file://`) — clean (only prose references to the grep itself in the review/report).

VERDICT: APPROVE
