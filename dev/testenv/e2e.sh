#!/usr/bin/env bash
# End-to-end Playwright suite against the test environment (not run in CI). Starts (or updates)
# the environment with up.sh, seeds it with seed.sh, builds web assets for the fixed-clock server
# harness, then runs the Playwright specs in dev/testenv/e2e/ with Chromium from nixpkgs:
#   - OIDC login (alice in group brinketask -> 302 + __Host- cookie + sign out; bob -> 403);
#   - Main flows (organization, task detail, quick add, search, shortcuts, trash/restore/undo,
#     Completed, preferences + zone notice, notification settings controls, smart lists across
#     midnight with both live zone rollover and the createApp({ nowInstant }) server clock hook
#     covering midnight rollover, recurrence Skip, and isolated encrypted test push);
#   - Artifact hygiene and teardown session revocation check (check-artifact-hygiene.mjs).
# Finally it checks the database: exactly 1 user (alice) and 1 Inbox, and no user for bob.
# Not destructive: data is kept and each spec cleans up its records so repeated runs stay clean.
#
# Usage: e2e.sh [--skip-build]   (--skip-build is passed to up.sh)
# Outside `nix develop` it re-runs itself inside the flake's devShell (Node.js, pnpm, browsers).
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

up_args=()
for arg in "$@"; do
  case $arg in
    --skip-build) up_args+=(--skip-build) ;;
    -h | --help)
      sed -n '2,13s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *) die "unknown argument: $arg (see --help)" ;;
  esac
done

if [[ -z ${PLAYWRIGHT_BROWSERS_PATH-} ]]; then
  require_commands nix
  log "entering the devShell (nix develop) for Node.js, pnpm and the Playwright browsers"
  exec nix develop "$REPO_ROOT" --command "$TESTENV_DIR/e2e.sh" "$@"
fi

require_rootless_podman
require_commands curl jq pnpm

"$TESTENV_DIR/up.sh" "${up_args[@]}"
"$TESTENV_DIR/seed.sh" --no-links

# The app must be configured for OIDC: /auth/login redirects to Pocket ID.
location=$(curl -s -o /dev/null -w '%{redirect_url}' --max-time 10 "$APP_LOCAL/auth/login")
[[ $location == "$POCKET_ID_URL/authorize?"* ]] ||
  die "/auth/login does not redirect to Pocket ID (got: ${location:-nothing}); see: podman logs $APP_CONTAINER"

log "installing the workspace dependencies (pnpm install --frozen-lockfile)"
(cd "$REPO_ROOT" && pnpm install --frozen-lockfile --silent)
log "building the web assets for the fixed-clock server harness"
(cd "$REPO_ROOT" && pnpm --filter @brinketask/web build)
log "type-checking the e2e tests"
(cd "$REPO_ROOT" && pnpm exec tsc -p dev/testenv/e2e)
log "verifying E2E artifact hygiene and session revocation"
(cd "$REPO_ROOT" && node dev/testenv/e2e/check-artifact-hygiene.mjs)

log "running the Playwright tests"
status=0
(cd "$REPO_ROOT" && pnpm exec playwright test --config dev/testenv/e2e/playwright.config.ts) ||
  status=$?

# --- Database checks ------------------------------------------------------------------------------

psql_value() {
  podman exec "$DB_CONTAINER" psql --username brinketask --dbname brinketask \
    --no-align --tuples-only --command "$1"
}

pocket_id_api_init
bob_id=$(api GET '/api/users?search=bob&pagination[limit]=100' |
  jq -r '.data[] | select(.username == "bob") | .id')
alice_id=$(api GET '/api/users?search=alice&pagination[limit]=100' |
  jq -r '.data[] | select(.username == "alice") | .id')
[[ -n $bob_id && -n $alice_id ]] || die "could not find alice and bob in Pocket ID"

failures=0
check() {
  if [[ $2 == "$3" ]]; then
    printf 'PASS  %s\n' "$1"
  else
    printf 'FAIL  %s (expected: %s, got: %s)\n' "$1" "$2" "$3"
    failures=$((failures + 1))
  fi
}

# The Pocket ID user id is the OIDC subject. The ids are UUIDs (checked by jq above being
# non-empty and by this pattern) before they are put into SQL.
[[ $bob_id =~ ^[0-9a-fA-F-]+$ && $alice_id =~ ^[0-9a-fA-F-]+$ ]] || die "unexpected Pocket ID user ids"
check "exactly 1 user in the database" 1 "$(psql_value 'SELECT count(*) FROM users')"
check "the user is alice" 1 "$(psql_value "SELECT count(*) FROM users WHERE oidc_subject = '$alice_id' AND oidc_issuer = '$POCKET_ID_URL'")"
check "no user for bob" 0 "$(psql_value "SELECT count(*) FROM users WHERE oidc_subject = '$bob_id' OR email = 'bob@example.com'")"
check "exactly 1 Inbox" 1 "$(psql_value "SELECT count(*) FROM lists WHERE kind = 'inbox'")"
check "alice owns the Inbox" 1 "$(psql_value "SELECT count(*) FROM list_members m JOIN lists l ON l.id = m.list_id JOIN users u ON u.id = m.user_id WHERE l.kind = 'inbox' AND m.role = 'owner' AND u.oidc_subject = '$alice_id'")"

if ((status != 0)); then
  printf 'FAIL  Playwright tests (exit status %s); failure output in dev/testenv/.e2e-results/\n' "$status"
  failures=$((failures + 1))
fi
if ((failures > 0)); then
  printf '\n%s check(s) failed\n' "$failures"
  exit 1
fi
printf '\nAll end-to-end checks passed.\n'
