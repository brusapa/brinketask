# Review of PR #51 by Gemini

## Summary

This PR is a strong, high-value deployment rehearsal pass on `docs/deployment.md`. It fixes a genuine silent data-loss bug in the Compose restore heredoc (`docker compose exec -T` consuming the remaining script from stdin), closes real operator gaps across NixOS, Docker Compose, and Podman Compose (ACME terms, VAPID `KEY=value` trap, persistent `0400` secret setup without sops-nix/agenix, PostgreSQL major-version defaults, host `nftables` forward-chain caveat, `umask 077` on manual dumps), adds automated backup and plain-SQL restore procedures, and introduces a two-VM `nixos-guide` check backed by `nix/tests/extract-guide-blocks.py`.

Overall the direction and coverage are solid, but there are four **IMPORTANT** issues (an off-host plain-SQL restore permissions trap, two extracted Compose blocks left untested in `nixos-guide.nix` including the silent data-loss regression guard, a brittle Markdown fence regex in `extract-guide-blocks.py`, and a literal private-network IP prefix in the rehearsal report) plus several **MINOR** hardening and test-hygiene improvements to address before merge.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Off-host plain-SQL restore instructions fail with `Permission denied` on `0600` dumps** (`docs/deployment.md:1091-1114`)
   - The prose tells operators restoring a dump copied back from the backup host to "put it somewhere `postgres` can read, such as `/var/backup/postgresql/`", and the block then runs `sudo -u postgres gzip -t "$DUMP"` and `sudo -u postgres zcat "$DUMP"`.
   - However, off-host dumps written by `brinketask-offsite-copy` are `0600`. When an operator copies a dump back from the backup host (owned by the operator or `root`, mode `0600`) and moves it into `/var/backup/postgresql/`, the `postgres` user still cannot read it, so `sudo -u postgres gzip -t "$DUMP"` fails with `Permission denied` during disaster recovery.
   - **Concrete fix:** Either read and decompress with `sudo gzip -t "$DUMP"` and `sudo zcat "$DUMP" | sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -q` (which works directly on both `/var/backup/postgresql/brinketask.sql.gz` and any `0600` file copied back from off-host without moving or `chown`ing it), or explicitly instruct the operator to run `sudo chown postgres "$DUMP"` after moving the file into `/var/backup/postgresql/`.

2. **`compose-dump.sh` and `compose-restore.sh` are extracted but never verified in `nixos-guide.nix` (no regression guard for Gap #1)** (`nix/tests/extract-guide-blocks.py:25-26`, `nix/tests/nixos-guide.nix:397-406`)
   - `extract-guide-blocks.py` selects `compose-dump.sh` and `compose-restore.sh`, which suggests they are checked by `nixos-guide.nix`. In practice, `nixos-guide.nix` never stages, syntax-checks (`bash -n`), or exercises either file — leaving Gap #1 (the silent data-loss bug where `docker compose exec -T` consumed the heredoc script and skipped `pg_restore` while exiting `0`) without any automated regression test.
   - **Concrete fix:** In the Compose subtest of `nix/tests/nixos-guide.nix`, stage `compose-dump.sh` and `compose-restore.sh`, run `bash -n` on both, and run `compose-restore.sh` against a small stub `docker` binary in `PATH` whose `exec -T` subcommand drains stdin (reproducing real `docker compose exec -T` behavior) and logs every call. Assert that `stop app`, `pg_restore --file=-`, `DROP DATABASE` / `CREATE DATABASE`, `pg_restore -d brinketask`, and the verification `SELECT count(*)` all execute; removing `< /dev/null` will then immediately fail the test.

3. **Brittle fenced-block regex in `extract-guide-blocks.py` can desync across the document** (`nix/tests/extract-guide-blocks.py:36`)
   - `re.findall(r"^[ ]*```[a-z]*\n(.*?)^[ ]*```$", text, flags=re.S | re.M)` only matches lowercase ASCII info strings (`[a-z]*`) and exact closing fences without trailing whitespace.
   - If any block anywhere in `docs/deployment.md` uses a hyphenated/uppercase/digit info string (e.g. `shell-session`, `Caddyfile`) or has a trailing space on a fence line, the opening fence is skipped, its closing fence is parsed as an *opening* fence, and subsequent prose and fences are swallowed into bogus blocks (reproduced below).
   - **Concrete fix:** Replace the regex with a short line-by-line state-machine parser that tracks open/close state (matching ```` ^([ ]*)(`{3,})([^\n]*)$ ```` to open and a matching closing fence of at least the same backtick length with optional trailing whitespace to close), and use `textwrap.dedent` for indentation stripping.

4. **Literal internal RFC 1918 subnet prefix committed in the report** (`tasks/DEPLOY-REHEARSAL.REPORT.md:59`)
   - The verification table row describing the diff hygiene grep includes a literal two-octet private-network prefix instead of a generic description. Per `AGENTS.md` and `docs/CONVENTIONS.md` §12, internal IP prefixes must not be committed to git.
   - **Concrete fix:** Replace the literal prefix on `tasks/DEPLOY-REHEARSAL.REPORT.md:59` with a generic description such as `private RFC 1918 IP prefixes`.

### MINOR

1. **Make `brinketask-offsite-copy` SSH/rsync flags explicit and clarify remote delete rights** (`docs/deployment.md:965-975`)
   - `rsync -e "ssh -i /var/lib/brinketask-offsite/id_ed25519"` relies implicitly on the source file's `0600` mode (masked by remote umask) and non-TTY SSH failure on host-key/auth problems. Passing `--chmod=F600` to `rsync` and `-o BatchMode=yes -o StrictHostKeyChecking=yes` to `ssh` enforces `0600` permissions on the backup host and strict non-interactive host-key verification explicitly.
   - Line 974 states "the BrinkeTask host never needs delete rights", whereas a plain `authorized_keys` entry gives the key an unrestricted shell on the backup user. Clarify that the copy job itself never deletes remote files (and optionally note `restrict` / `rrsync` in `authorized_keys` if the operator wants the backup host to enforce append-only access).

2. **Avoid unquoted `$compose` expansion in `compose-backup.sh`** (`docs/deployment.md:990,996,998`)
   - `$compose exec -T ...` relies on unquoted word splitting (which also enables pathname expansion). Use `read -r -a compose <<< "${BRINKETASK_COMPOSE:-docker compose}"` and invoke `"${compose[@]}" exec -T ...`.
   - Also note that `cd "$BRINKETASK_COMPOSE_DIR"` runs before resolving `backup_dir`, so a relative `BRINKETASK_BACKUP_DIR` resolves inside the compose directory rather than the caller's working directory (safe with the documented systemd units, which use absolute paths, but worth resolving `backup_dir` first or documenting that it should be absolute).

3. **Stale "Both blocks" wording and heredoc stdin hardening in restore section** (`docs/deployment.md:1072-1145`)
   - Line 1145 says "Both blocks intentionally leave BrinkeTask **stopped**", but there are now three restore blocks (NixOS custom format, NixOS `services.postgresqlBackup` plain SQL, and Compose). Update to "All three blocks" (or "All restore blocks").
   - In `nixos-restore.sh` and `nixos-restore-sql.sh`, `sudo` commands inside `bash <<'EOF'` do not redirect stdin. Stock NixOS does not enable `Defaults use_pty`, so they work as tested, but hosts with `Defaults use_pty` enabled in sudoers can suffer the same heredoc stdin-consumption failure as `docker compose exec -T`. Wrapping each heredoc body in `{ ... }` (so Bash parses the entire compound command before executing any line) or adding `< /dev/null` on `sudo` calls prevents stdin consumption structurally across all three restore blocks.

4. **Tighten assertions and drift protection in `nixos-guide.nix`** (`nix/tests/nixos-guide.nix:135-199,350-354,373,418,422-425`)
   - `nixos-dump.sh` (line 373) and the off-host copy on `backup` (line 418) do not assert mode `600` (`stat -c '%a'`), leaving Gap #13's `(umask 077; ...)` and remote dump confidentiality unasserted.
   - The journal leak check (lines 422-425) does not first assert a positive log line from `brinketask.service` (e.g. `database migrations up to date`), as recommended by `docs/CONVENTIONS.md` §11 to prevent vacuous passes.
   - The VAPID OpenSSL check (lines 350-354) checks `e.getPrivateKey().length === 32` *after* `e.setPrivateKey(...)`, which always returns 32 even if the decoded input was shorter or carried `=` padding; check the decoded `Buffer` length (`=== 32`) and canonical unpadded round-trip (`raw.toString('base64url') === priv`) directly to match `apps/server/src/config.ts`.
   - Unlike `nixos-backup-config.nix` (imported verbatim from `docs/deployment.md`), the section 4 NixOS configuration (lines 135-199) is copied by hand into `nixos-guide.nix`; future edits to section 4 in `docs/deployment.md` could silently drift from the tested module.

---

## What I verified

- `git status --short && git log --oneline origin/main..HEAD && git diff --stat origin/main...HEAD` — clean working tree; 3 commits (`bdbe05c`, `56a0354`, `a5e67a4`), 7 files changed (`+863/-20`).
- `git diff --check origin/main...HEAD` — passed (no whitespace errors).
- `python3 -I nix/tests/extract-guide-blocks.py docs/deployment.md <tmpdir>` — extracted all 13 blocks cleanly and verified each extracted file's contents.
- `nix develop --command shellcheck --shell=bash <extracted compose-backup.sh>` and across all extracted `.sh` blocks — `compose-backup.sh` and all other blocks exited `0` (only an expected SC2024 warning on `nixos-dump.sh` where `>` is intentionally opened by the caller with `umask 077`).
- `nix develop --command nixfmt --check nix/tests/nixos-guide.nix flake.nix` — passed (exit `0`).
- `nix eval --raw .#checks.x86_64-linux.nixos-guide.drvPath` — evaluated cleanly to a VM test derivation without errors.
- Targeted Python reproduction of `extract-guide-blocks.py`'s regex against a hyphenated fence info string (` ```sh-test `) — confirmed it desyncs and captures prose plus the following block's opening fence (`['\nprose\n\n```sh\necho b\n']`).
- Targeted Bash reproduction comparing `bash <<'EOF'` with a stdin-reading child (`cat > /dev/null`) vs. `{ ... }` inside `bash <<'EOF'` — confirmed `bash <<'EOF'` drops remaining lines and exits `0` when a child reads stdin, while `{ ... }` prevents stdin consumption.
- Local `rsync` permission test (`0600` source under `0022` umask without `-p`/`--chmod`) — confirmed new destination file inherits `0600` (`src & ~umask`).
- Diff privacy scan across `git diff origin/main...HEAD` — clean of hostnames, emails, absolute home paths, and `file://` links except the literal RFC 1918 prefix noted in `tasks/DEPLOY-REHEARSAL.REPORT.md:59`.
- Cross-checked `docs/deployment.md` claims against `apps/server/src/config.ts`, `apps/server/src/db/migrate.ts`, `apps/server/drizzle/` (10 migrations), `compose.yaml`, `nix/module.nix`, `nix/image.nix`, and nixpkgs' `postgresql.nix` / `postgresql-backup.nix` / `sudo.nix` — all option names, error messages, log strings, and PostgreSQL 18 defaults match.

VERDICT: CHANGES_REQUESTED
