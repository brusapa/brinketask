# Test environment (rootless Podman pod)

A one-command test environment for the dev/test host: PostgreSQL, a test
[Pocket ID](https://pocket-id.org) and BrinkeTask in one rootless Podman pod, reachable **only through
an SSH tunnel**. Nothing listens outside `127.0.0.1` and no firewall rules are touched. It is the
target of the OIDC login and of the end-to-end tests (`e2e.sh`). See SPEC-MVP.md §7.

| Container | Image | Published on the host |
| --- | --- | --- |
| `brinketask-test-app` | `localhost/brinketask:dev` (built with `nix build .#image`) | `127.0.0.1:8080` |
| `brinketask-test-pocket-id` | `ghcr.io/pocket-id/pocket-id:v2.19.3@sha256:189e03bb…` (tag and digest pinned in `lib.sh`) | `127.0.0.1:1411` |
| `brinketask-test-db` | `docker.io/library/postgres:18-alpine` | not published |

Pocket ID is pinned to the version of the `pocket-id` package in the targeted nixpkgs release
(nixos-26.11: 2.19.3), which is what production runs (DECISIONS.md). Its data volume is tied to the
version that created it: `up.sh` records it in `.state/pocket-id-version` and refuses to start
another version on that volume (see Troubleshooting); changing the pin needs `reset.sh --yes`.

The containers share the pod's `localhost`, so the URLs are the same for the browser (through the
tunnel) and for the containers: BrinkeTask `http://localhost:8080`, Pocket ID (OIDC issuer)
`http://localhost:1411`. `http://localhost` is a secure context for browsers, so passkeys and
`Secure` cookies work without TLS.

## Prerequisites

On the test host:

- rootless Podman (the scripts refuse to run under rootful Podman, and never use Docker);
- Nix with flakes (to build the app image; not needed with `up.sh --skip-build`);
- `bash`, `curl`, `jq`, `openssl`, `ss` (iproute2), `sha256sum`, and `node` (only to generate the Web Push VAPID key pair on first run, or to restore a missing public key; Node with JWK export support, checked before any state is written).

`nix develop` provides `shellcheck` for working on the scripts; `nix flake check` runs it too.

## Start, stop, reset

All scripts can be run from any directory.

```sh
dev/testenv/up.sh        # build + load the image, create/start the pod (idempotent)
dev/testenv/seed.sh      # create the test users and the OIDC client in Pocket ID (idempotent)
dev/testenv/status.sh    # pod/container state and health probes; exit 1 if something is down
dev/testenv/down.sh      # stop and remove the pod; volumes and secrets are kept
dev/testenv/reset.sh --yes   # also delete the volumes and the secrets: start from scratch
dev/testenv/smoke.sh     # DESTRUCTIVE: reset + up + seed, then automated checks
dev/testenv/e2e.sh       # up + seed, then the Playwright login tests (keeps the data)
```

- `up.sh` builds the image with `nix build .#image` and loads it into Podman only when the build
  output changed. `up.sh --skip-build` reuses the already loaded `brinketask:dev`. Running `up.sh`
  again after changing the code rebuilds the image and recreates only the app container.
- Containers are recreated when their image, environment or options change; otherwise `up.sh`
  just makes sure they are running. The data lives in the volumes `brinketask-test-db-data` and
  `brinketask-test-pocket-id-data`.
- After a host reboot, run `up.sh` again (the pod has no systemd units).

### Generated secrets: `dev/testenv/.state/`

On its first run `up.sh` generates with `openssl rand` the PostgreSQL password, the Pocket ID
encryption key, the Pocket ID static API key and the OIDC client secret, into
`dev/testenv/.state/` (git-ignored, directory `0700`, files `0600`). It also writes there the
environment files of the containers (`db.env`, `pocket-id.env`, `app.env`). `seed.sh` writes
`oidc-client.env` with the issuer, client id, client secret, redirect URI and allowed group.
`reset.sh --yes` deletes the directory together with the volumes. If a volume exists but a secret
it depends on is missing or empty, `up.sh` refuses to start before generating or rewriting
anything, and names the file: the database volume needs `postgres-password`; the Pocket ID volume
needs `pocket-id-encryption-key`, `pocket-id-api-key` and `oidc-client-secret`. Restore the file,
or run `reset.sh --yes`. A Podman error while checking whether a volume (or pod, container or
image) exists is never taken to mean "absent": `podman ... exists` exits 1 only for a missing
object, so any other status stops the scripts with an error naming the object and the status.
The volume checks run before `up.sh` generates or rewrites any state; later pod, container and
image checks can stop it after state files were created. `up.sh` also records in `.state/app-image` the path of the image archive
it loaded and the resulting image id; it skips `podman load` only when both still match.

No secret is ever passed as a process argument (visible to every local user through `ps`): the
scripts read secrets from the files, `jq` with `--rawfile`, and request bodies and headers reach
`curl` on standard input or through files in a private temporary directory.

## Configuration

Pocket ID (`pocket-id.env`): `APP_URL=http://localhost:1411` (the issuer), `TRUST_PROXY=false`,
`ANALYTICS_DISABLED=true`, `VERSION_CHECK_DISABLED=true`, `ICON_LIBRARY_URL=disabled`,
`ENCRYPTION_KEY` and `STATIC_API_KEY` from `.state/`. It uses its default SQLite database in its
own volume. `ALLOW_INSECURE_CALLBACK_URLS` is **not** needed: Pocket ID rejects plain-HTTP
callback URLs except on loopback hosts such as `localhost` (v2.19.3 uses fosite's
`IsRedirectURISecure`; the e2e test logs in through `http://localhost:8080/auth/callback`).

BrinkeTask (`app.env`): `BRINKETASK_PUBLIC_URL=http://localhost:8080`,
`DATABASE_URL=postgres://brinketask:…@localhost:5432/brinketask` and the OIDC variables of
SPEC-MVP.md §6 (`BRINKETASK_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI`,
`_ALLOWED_GROUP`), so the login works as soon as `seed.sh` has created the client. The
container is hardened like in `compose.yaml` (read-only root, no capabilities,
`no-new-privileges`).

## Seed data

`seed.sh` creates, or repairs if they drifted:

- group `brinketask`;
- user `alice` (`alice@example.com`), member of `brinketask`;
- user `bob` (`bob@example.com`), member of no group;
- confidential OIDC client `brinketask-test` with redirect URI
  `http://localhost:8080/auth/callback`, PKCE required and the client
  secret from `.state/oidc-client-secret` as its only secret. The client is **not** restricted to
  the group in Pocket ID: bob must be able to sign in so that BrinkeTask itself answers 403 based
  on the `groups` claim. The scopes `openid profile email groups` are available to every client
  and the `groups` claim is in the ID token and in userinfo.

Then it prints one-time login links for alice and bob (valid for 1 hour; run `seed.sh` again for
new ones, or `seed.sh --no-links` to skip them).

### Pocket ID admin API

`seed.sh` and `smoke.sh` authenticate with the static API key (`STATIC_API_KEY`, sent as the
`X-API-Key` header), which Pocket ID accepts on every admin endpoint. The endpoints below were
checked against the source of the `v2.19.3` tag (route registrations in
`backend/internal/controller/` and `backend/internal/onetimeaccess/`, request bodies in
`backend/internal/dto/`) and against a running instance. Pocket ID v2 has no `/api/admin` prefix
(v3 added it) and updates clients with `PUT` (a full replacement; v3 uses a JSON merge `PATCH`):

| Endpoint | Used for |
| --- | --- |
| `GET /api/user-groups?search=&pagination[limit]=` | find the group |
| `POST /api/user-groups` | create the group (`name`, `friendlyName`) |
| `GET /api/user-groups/{id}` | group members (smoke test) |
| `GET /api/users?search=&pagination[limit]=` | find users / list all users |
| `POST /api/users` | create a user (`username`, names, `email`, `userGroupIds`) |
| `GET /api/users/{id}/groups` | a user's groups |
| `PUT /api/users/{id}/user-groups` | set a user's groups (`userGroupIds`) |
| `POST /api/users/{id}/one-time-access-token` | one-time login code (`ttl`), opened at `/lc/{code}` |
| `GET /api/oidc/clients/{id}` | read the client (404 if missing) |
| `GET /api/oidc/clients` | list clients (smoke test) |
| `POST /api/oidc/clients` | create the client with a fixed `id` |
| `PUT /api/oidc/clients/{id}` | repair drifted client settings (full replacement; secrets are kept) |
| `GET /api/oidc/clients/{id}/secrets` | list the client secrets (only their prefixes) |
| `POST /api/oidc/clients/{id}/secrets` | install our secret (`secret`) |
| `DELETE /api/oidc/clients/{id}/secrets/{secretId}` | remove the secret generated on creation |
| `GET /api/oidc/clients/{id}/preview/{userId}?scopes=` | ID token / userinfo claims preview (smoke test) |
| `POST /api/oidc/introspect` | check the client secret with HTTP Basic auth (smoke test) |
| `GET /.well-known/openid-configuration` | readiness and issuer check |

## Access through the SSH tunnel

From your own machine (placeholders: use your user and the test host's name):

```sh
ssh -L 8080:127.0.0.1:8080 -L 1411:127.0.0.1:1411 <user>@<test-host>
```

Keep the session open and browse to `http://localhost:8080` (BrinkeTask) and
`http://localhost:1411` (Pocket ID). Always use `localhost`, not `127.0.0.1`: the issuer, the
passkeys' relying party and the cookies are bound to `localhost`.

### Registering a passkey for alice

1. On the test host, run `dev/testenv/seed.sh` and copy alice's link
   (`http://localhost:1411/lc/<code>`).
2. With the tunnel open, paste the link into Chrome or Firefox on your machine. Pocket ID redeems
   the code, signs alice in and opens **My Account**.
3. In the **Passkeys** section, click **Add Passkey** and follow the browser's prompt (platform
   authenticator, phone or security key). Optionally rename it.
4. From now on alice signs in at `http://localhost:1411` with the passkey. Do the same for bob
   (with another browser profile, or after signing out) to test the "not in the group" case.

### Logging in to BrinkeTask

With the tunnel open, browse to `http://localhost:8080` and click **Sign in**. BrinkeTask
redirects to Pocket ID (`http://localhost:1411`); sign in there (passkey, or a one-time link from
`seed.sh`), confirm with **Sign in** on the "Sign in to BrinkeTask (test)" page (the consent
screen, shown the first time), and you are back in BrinkeTask, signed in.
alice lands in the app (her name is shown); bob gets **Access denied** (403) and no account is
created for him. **Sign out** ends the BrinkeTask session only (not the Pocket ID one).

Passkeys live in the Pocket ID volume: `down.sh`/`up.sh` keep them, `reset.sh --yes` and
`smoke.sh` delete them (and the browser keeps a passkey that no longer exists on the server;
delete it in the browser's or the OS's passkey manager).

## Automated check

`dev/testenv/smoke.sh` (non-interactive, **destructive**) runs `reset.sh --yes`, `up.sh` and
`seed.sh`, then checks: `/livez` and `/healthz` answer 200; the discovery `issuer` is
`http://localhost:1411`; Pocket ID has exactly the users alice and bob (besides the admin user
behind the static API key, which v2 lists with the fixed id `00000000-…`), alice in `brinketask` and
bob in no group (also in the ID token claims preview); the client exists with the expected redirect
URI, PKCE and secret; ports 8080 and 1411 only listen on `127.0.0.1` (`ss -ltn`); and a second
`seed.sh` run changes nothing. Finally, with the volumes present, it hides each volume secret in
turn and checks that `up.sh` fails, names the file and changes nothing, and that it starts again
once the secret is restored. It then puts a `podman` wrapper first on `PATH` that makes volume
lookups fail with status 125, and checks that `up.sh` stops, names the volume and the status, and
changes nothing even with a secret missing. It also checks that Pocket ID runs the pinned image
(tag, digest and the image's version label), and that `up.sh` refuses, changing nothing and
pointing to `reset.sh`, to start it on a volume recorded for another version or without a
recorded version. If the test exits while a secret is hidden and cannot
put it back, it keeps the backup, prints where it is and exits non-zero. One-time login codes are redacted from its output. It exits non-zero
on any failure.

## End-to-end test suite

`dev/testenv/e2e.sh` (non-interactive, **not** destructive) runs `up.sh` (pass `--skip-build` to
reuse the loaded image) and `seed.sh --no-links`, checks that `/auth/login` redirects to Pocket
ID, builds `apps/web` for the fixed-clock server harness, type-checks `dev/testenv/e2e/`, verifies
artifact hygiene and session revocation (`check-artifact-hygiene.mjs`), and runs the Playwright
suite in `dev/testenv/e2e/` with headless Chromium:

- **`login.spec.ts`** (real OIDC login against Pocket ID; disables retained trace/screenshot/video
  artifacts because it navigates directly to single-use `/lc/<code>` URLs):
  - **alice**: requests a 16-minute one-time access token from the Pocket ID admin API (v2 issues
    6-character codes up to 15 minutes, which its code page does not submit when email login codes
    are disabled), redeems `/lc/<code>`, clicks **Sign in** in BrinkeTask and accepts consent if
    shown. Asserts the callback's 302, the `__Host-brinketask-session` cookie attributes
    (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain` in both `Set-Cookie` and the
    browser cookie jar), her name on the page, 200 with her profile on `/api/v1/me`, then
    **Sign out** and 401.
  - **bob**: same flow; callback answers 403 with "Access denied", no session cookie is set and
    `/api/v1/me` answers 401.
- **Main flow specs against the live Podman pod** (reuse one real OIDC login for `alice` per worker
  via a worker-scoped Playwright fixture backed by `alice-login-helper.mjs` in an isolated child
  process — outside Playwright's artifact recorder — and disable `trace`, `screenshot`, and `video`
  by default in `playwright.config.ts`, per-spec via `test.use(...)`, and via a fail-closed runtime
  guard in `helpers.ts` so neither `/lc/<code>` URLs nor the imported `__Host-brinketask-session`
  cookie can land in retained failure artifacts; worker teardown always revokes the session via
  `POST /auth/logout` and asserts `GET /api/v1/me` returns `401`; each spec keeps `localStorage`,
  `timezoneId`, and Playwright's `page.clock` isolated, cleans up its created records, and restores
  Alice's snapshotted profile preferences in `finally`, surfacing any cleanup failures):
  - **`organization.spec.ts`**: folder, list, and tag CRUD; Inbox immutability; keyboard Move up
    and pointer drag reordering; moving tasks between lists; folder delete detaching lists and
    list delete soft-deleting tasks.
  - **`tasks-detail.spec.ts`**: priorities, all-day vs datetime dates, pinned time zone, recurrence
    editor presets/custom/preview (with saved weekdays), reminders (add, remove, 5-reminder cap,
    date-type change warnings), subtasks & checklist rendering, non-recurring parent "Complete
    subtasks too?" Yes/No prompt, optimistic-concurrency `409` reload, and a fixed-server-clock
    `Skip occurrence` test asserting the exact next occurrence, open status, and saved weekdays.
  - **`quick-add-search-shortcuts.spec.ts`**: Playwright `page.clock` fixed clock for Quick Add
    chips (`#tag`, `!high`, `^List`, English dates), chip dismissal restoring text, unknown tokens
    staying text; Search across title, description, and checklist; keyboard shortcuts (`/`, `Esc`,
    `ArrowDown`/`ArrowUp`).
  - **`trash-restore-undo-completed.spec.ts`**: Undo complete (non-recurring and recurring),
    Completed view (non-recurring + recurring occurrences + opening task detail), soft-delete
    (trash) + Undo restore (`POST /api/v1/tasks/:id/restore`), and 404 / "Task not found." after
    deletion.
  - **`preferences-notifications.spec.ts`**: browser time zone notice (`Switch to America/New_York?`
    with both Keep persistence and Switch), Preferences (time zone, first day of week, date/time
    format, default all-day reminder time, System/Light/Dark theme), Notification settings controls
    (without sending a live push to existing devices), and Notification Report range switching.
  - **`smart-lists-live.spec.ts`**: Today (Overdue + Today), Tomorrow, Next 7 Days, priority sort,
    dated subtasks with parent references, and civil midnight rollover across a profile time zone
    transition on the live Podman container.
- **Fixed server clock hook (`midnight-clock.spec.ts`, `tasks-detail.spec.ts`)**:
  - The production binary (`apps/server/src/main.ts`) does not expose a runtime clock override;
    the existing server clock injection hook is `createApp({ nowInstant })` (and
    `ReminderScheduler({ now })`).
  - `apps/server/src/test/e2e-clock-server.ts` (test-only, never imported by `main.ts` or bundled
    into production) boots `createApp({ nowInstant })` against a throwaway PostgreSQL 18 cluster,
    the built `apps/web/dist` SPA, `FakeIdp`, and `FakePushServer`, accepting JSON commands on
    `stdin` to advance `nowInstant` and run deterministic scheduler ticks (wrapped by
    `dev/testenv/e2e/clock-harness.ts`).
  - `midnight-clock.spec.ts` synchronizes Playwright's `page.clock` and the server's `nowInstant`
    hook to step `Europe/Madrid` from `2026-06-15 23:55` to `2026-06-16 00:05` across midnight in
    Today/Overdue/Tomorrow/Next 7 Days, then verifies an encrypted RFC 8291 test push, a scheduled
    reminder push, and the Settings Notification Report (`Pass · 1 of 1 eligible (100%)`).
  - `tasks-detail.spec.ts` also uses `ClockHarness` to evaluate `Skip occurrence` against a fixed
    server instant (`2026-06-15T10:00:00Z`) and assert the exact next occurrence, open status, and
    saved weekdays without depending on the real system date.

- **Artifact hygiene & session revocation verification (`check-artifact-hygiene.mjs`)**:
  - Run automatically by `e2e.sh` (and runnable standalone inside `nix develop` with
    `node dev/testenv/e2e/check-artifact-hygiene.mjs`, needing no Podman pod).
  - Runs a negative control (passing synthetic secrets via environment variables, confirming
    `trace: 'retain-on-failure'` leaks a synthetic session cookie and `/lc/<code>` URL into
    `trace.zip`'s `.trace`/`.network` records, and that the ZIP scanner catches both), then
    triggers forced failures under the real `playwright.config.ts` and `helpers.ts` and asserts
    zero retained trace/screenshot/video files and zero occurrences of the synthetic cookie or
    one-time login URL in any retained file or output. Also verifies the fail-closed `--trace on`
    and `recordVideo` guards, `revokeSessionCookie` (`POST /auth/logout` -> 204, `GET /api/v1/me`
    -> 401, sanitized errors on failure), host-scoped `revokeContextSessionCookie` (ignoring
    same-named cookies on other hosts), Chromium's rejection of invalid `__Host-` cookies, and
    the shared `runLoginCallbackFlow` helper used by `login.spec.ts` (capturing the issued
    `Set-Cookie` value before status/attribute assertions so forced failures on `SameSite=Strict`,
    browser-rejected `Domain`, browser-rejected missing `Secure`, bad HTTP status, or leaked
    `403` cookies all revoke the session with replay returning `401`).

Afterwards `e2e.sh` checks the pod database through `podman exec`: exactly one user (alice, by
issuer and Pocket ID user id), no user for bob, exactly one Inbox, owned by alice. The data is
kept, so running it repeatedly gives the same counts. Failure output goes to
`dev/testenv/.e2e-results/` (live-pod specs disable `trace`, `screenshot`, and `video`; only the
isolated throwaway-server `midnight-clock.spec.ts` retains traces on failure).

The browsers come from nixpkgs (`playwright-driver.browsers`, exposed by `nix develop` through
`PLAYWRIGHT_BROWSERS_PATH`); `@playwright/test` is pinned to the same version, and nothing is
downloaded at run time. Outside `nix develop`, `e2e.sh` re-runs itself inside it. It is not run in
CI (it needs the Podman pod).

## Troubleshooting

- **A script fails**: `dev/testenv/status.sh`, then the logs:
  `podman logs brinketask-test-app` (JSON lines), `podman logs brinketask-test-pocket-id`,
  `podman logs brinketask-test-db`.
- **`missing or empty secret: dev/testenv/.state/… (needed by volume …)`**: a secret the volume was
  initialised with is gone; restore that file from a backup, or run `reset.sh --yes`.
- **`Pocket ID version changed: volume … holds data of Pocket ID …, lib.sh pins …`**: the Pocket ID
  pin in `lib.sh` changed since the volume was created (or the volume predates the version record,
  i.e. it was created by v3.0.0). Pocket ID cannot run on data written by a newer version, and
  the test data is disposable: run `reset.sh --yes`, then `up.sh` and `seed.sh` (passkeys must be
  registered again).
- **Port 8080 or 1411 already in use** on the test host (`up.sh` fails to start the pod): find the
  process with `ss -ltnp | grep -E ':(8080|1411)\b'`. On your machine, the same error from `ssh -L`
  means a local process uses the port; stop it (the URLs must stay on 8080 and 1411).
- **`channel … open failed: connect failed`** in the SSH session: the environment is not running
  on the test host; run `up.sh`.
- **The login link says the code is invalid or expired**: codes are single-use and last 1 hour;
  run `seed.sh` again for new ones.
- **The browser offers no passkey or WebAuthn fails**: make sure the address bar says
  `http://localhost:1411` (not `127.0.0.1` or the host's name).
- **`nix build` crashes with exit code 139** (the host has faulty RAM): `up.sh` retries once; if it
  fails again, run it again.
- **Pocket ID logs `Failed to download the FIDO metadata … 429`**: harmless; the FIDO metadata only
  provides authenticator names and icons.
- **`e2e.sh`: `/auth/login does not redirect to Pocket ID`**: the app has no OIDC settings
  or cannot reach Pocket ID; check `podman logs brinketask-test-app` for `OIDC discovery failed`.
- **The login ends on "Sign-in expired"**: the attempt took more than 10 minutes, was started in
  another browser, or the callback page was reloaded; click **Try again**.
- **Starting over**: `dev/testenv/reset.sh --yes && dev/testenv/up.sh && dev/testenv/seed.sh`.

## Known limitations

- The secrets reach the containers through `--env-file`, so `podman inspect` shows them to the
  same (unprivileged) user. Acceptable for a throwaway test environment.
- `seed.sh` recognises its client secret by the prefix Pocket ID stores (the full secret is never
  returned). The smoke test verifies the full secret through the introspection endpoint.
- The FIDO metadata for passkey attestation is downloaded from the FIDO Alliance by Pocket ID at
  startup (its default); the test host therefore needs outbound HTTPS.
