#!/usr/bin/env bash
# Non-interactive end-to-end check of the test environment. DESTRUCTIVE: starts from scratch with
# `reset.sh --yes`, then runs up.sh and seed.sh and asserts that:
#   - BrinkeTask answers 200 on /livez and /healthz;
#   - the OIDC discovery document's issuer is http://localhost:1411;
#   - Pocket ID has exactly the users alice and bob, alice in group brinketask and bob not, and
#     the ID token claims preview carries the groups claim accordingly;
#   - the client brinketask-test exists with the expected redirect URI and PKCE, and accepts the
#     secret from .state/;
#   - ports 8080 and 1411 only listen on 127.0.0.1;
#   - a second seed.sh run changes nothing;
#   - with the volumes present, up.sh refuses to start when any secret a volume depends on is
#     missing (naming the file and changing nothing), and starts again once it is restored;
#   - up.sh stops without changing anything when a volume lookup fails with a Podman error;
#   - Pocket ID runs the pinned version, and up.sh refuses (changing nothing, pointing to reset.sh)
#     to start it on a volume recorded for another version or without a recorded version.
# Exits non-zero on any failure. One-time login codes are redacted from the output.
#
# Usage: smoke.sh [--skip-build]   (--skip-build is passed to up.sh)
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

up_args=()
for arg in "$@"; do
  case $arg in
    --skip-build) up_args+=(--skip-build) ;;
    -h | --help)
      sed -n '2,17s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *) die "unknown argument: $arg (see --help)" ;;
  esac
done

require_rootless_podman
require_commands curl jq ss

failures=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  failures=$((failures + 1))
}
# expect DESCRIPTION EXPECTED ACTUAL
expect() {
  if [[ $2 == "$3" ]]; then
    pass "$1"
  else
    fail "$1 (expected: $2, got: $3)"
  fi
}

# Runs seed.sh, printing its output with the one-time login codes redacted, and saves the
# redacted output to the given file.
run_seed() {
  "$TESTENV_DIR/seed.sh" 2>&1 | sed -E 's#(/lc/)[A-Za-z0-9]+#\1<redacted>#' | tee "$1"
}

http_status() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true
}

# A summary of everything seed.sh manages; identical before and after a second seed.sh run means
# the run changed nothing (ids included, so nothing was deleted and recreated).
snapshot() {
  jq -n --arg static "$STATIC_API_KEY_USER_ID" \
    --argjson users "$(api GET '/api/users?pagination[limit]=100')" \
    --argjson groups "$(api GET '/api/user-groups?pagination[limit]=100')" \
    --argjson clients "$(api GET '/api/oidc/clients?pagination[limit]=100')" \
    --argjson secrets "$(api GET "/api/oidc/clients/$OIDC_CLIENT_ID/secrets")" '{
      users: [$users.data[] | select(.id != $static) | {id, username, groups: ([.userGroups[]?.name] | sort)}] | sort_by(.username),
      groups: [$groups.data[] | {id, name, userCount}] | sort_by(.name),
      clients: [$clients.data[] | {id, name}] | sort_by(.id),
      secrets: [$secrets[] | {id, prefix}] | sort_by(.id)
    }'
}

work=$(mktemp -d)
cleanup() { rm -rf -- "$work"; }
trap cleanup EXIT

printf '### reset.sh --yes\n'
"$TESTENV_DIR/reset.sh" --yes
printf '\n### up.sh%s\n' "${up_args[*]/#/ }"
"$TESTENV_DIR/up.sh" "${up_args[@]}"
printf '\n### seed.sh (first run)\n'
run_seed "$work/seed1.log"

# pocket_id_api_init replaces the EXIT trap; keep removing our own directory too.
pocket_id_api_init
api_dir=$API_WORK_DIR
# The state-loss guard checks below move secrets into $work/hidden/; put them back on any exit.
# Fails if any of them could not be restored.
restore_hidden() {
  local file ok=true
  [[ -d $work/hidden ]] || return 0
  for file in "$work"/hidden/*; do
    [[ -e $file ]] || continue
    if cp -p -- "$file" "$STATE_DIR/" && cmp -s -- "$file" "$STATE_DIR/${file##*/}"; then
      rm -f -- "$file"
    else
      printf 'ERROR: could not restore dev/testenv/.state/%s\n' "${file##*/}" >&2
      ok=false
    fi
  done
  $ok
}
# Removes the temporary directories, except the backup of a secret that could not be restored:
# then it keeps that backup (and nothing else), says where it is and exits non-zero.
on_exit() {
  local status=$?
  rm -rf -- "$api_dir"
  if restore_hidden; then
    rm -rf -- "$work"
  else
    find "$work" -mindepth 1 -maxdepth 1 ! -name hidden -exec rm -rf -- {} +
    printf 'ERROR: the backup of the secret(s) above is kept in %s; copy it to dev/testenv/.state/\n' \
      "$work/hidden" >&2
    ((status != 0)) || status=1
  fi
  exit "$status"
}
trap on_exit EXIT

printf '\n### Assertions\n'

# Podman names an image pulled by tag and digest by its digest only.
expect "Pocket ID runs the pinned image digest" "${POCKET_ID_IMAGE%%:*}@$POCKET_ID_DIGEST" \
  "$(podman container inspect --format '{{.ImageName}}' "$POCKET_ID_CONTAINER")"
expect "the Pocket ID image is version ${POCKET_ID_VERSION#v}" "${POCKET_ID_VERSION#v}" \
  "$(podman image inspect --format '{{index .Labels "org.opencontainers.image.version"}}' "$POCKET_ID_IMAGE")"
expect ".state/pocket-id-version records $POCKET_ID_VERSION" "$POCKET_ID_VERSION" \
  "$(cat "$STATE_DIR/pocket-id-version")"
expect "BrinkeTask /livez answers 200" 200 "$(http_status "$APP_LOCAL/livez")"
expect "BrinkeTask /healthz answers 200" 200 "$(http_status "$APP_LOCAL/healthz")"
# Web Push is configured: the app received the generated VAPID public key and serves the (session-protected) config route.
# Only the public entry is extracted from the container config; the environment also holds the private key.
vapid_public=$(cat "$STATE_DIR/vapid-public-key")
[[ -n $vapid_public ]] || fail "the generated VAPID public key file is empty"
expect "the app container has the generated VAPID public key" "$vapid_public" \
  "$(podman container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$APP_CONTAINER" |
    sed -n 's/^BRINKETASK_VAPID_PUBLIC_KEY=//p')"
expect "GET /api/v1/push/config requires a session (401)" 401 "$(http_status "$APP_LOCAL/api/v1/push/config")"

issuer=$(curl -s --max-time 10 "$POCKET_ID_LOCAL/.well-known/openid-configuration" | jq -r .issuer)
expect "OIDC discovery issuer is $POCKET_ID_URL" "$POCKET_ID_URL" "$issuer"

# Pocket ID v2 lists the user behind the static API key (a fixed all-zero id) among the users.
users=$(api GET '/api/users?pagination[limit]=100' |
  jq --arg static "$STATIC_API_KEY_USER_ID" '.data |= map(select(.id != $static))')
expect "Pocket ID has exactly 2 users (besides the static API key user)" 2 "$(jq '.data | length' <<<"$users")"
expect "the users are alice and bob" '["alice","bob"]' "$(jq -c '[.data[].username] | sort' <<<"$users")"
alice_id=$(jq -r '.data[] | select(.username == "alice") | .id' <<<"$users")
bob_id=$(jq -r '.data[] | select(.username == "bob") | .id' <<<"$users")

expect "alice's groups are [$ALLOWED_GROUP]" "[\"$ALLOWED_GROUP\"]" \
  "$(api GET "/api/users/$alice_id/groups" | jq -c '[.[].name] | sort')"
expect "bob is in no group" '[]' "$(api GET "/api/users/$bob_id/groups" | jq -c '[.[].name]')"

group_id=$(api GET "/api/user-groups?pagination[limit]=100" |
  jq -r --arg g "$ALLOWED_GROUP" '.data[] | select(.name == $g) | .id')
expect "group $ALLOWED_GROUP has exactly the member alice" '["alice"]' \
  "$(api GET "/api/user-groups/$group_id" | jq -c '[.users[].username] | sort')"

scopes='openid%20profile%20email%20groups'
expect "alice's ID token carries groups=[$ALLOWED_GROUP]" "[\"$ALLOWED_GROUP\"]" \
  "$(api GET "/api/oidc/clients/$OIDC_CLIENT_ID/preview/$alice_id?scopes=$scopes" | jq -c '.idToken.groups')"
expect "bob's ID token does not carry $ALLOWED_GROUP" false \
  "$(api GET "/api/oidc/clients/$OIDC_CLIENT_ID/preview/$bob_id?scopes=$scopes" |
    jq --arg g "$ALLOWED_GROUP" '.idToken.groups // [] | index($g) != null')"

client=$(api_get_optional "/api/oidc/clients/$OIDC_CLIENT_ID")
if [[ -z $client ]]; then
  fail "client $OIDC_CLIENT_ID exists"
else
  pass "client $OIDC_CLIENT_ID exists"
  expect "client redirect URIs are [$OIDC_REDIRECT_URI]" "[\"$OIDC_REDIRECT_URI\"]" \
    "$(jq -c '.callbackURLs' <<<"$client")"
  expect "client requires PKCE" true "$(jq '.pkceEnabled' <<<"$client")"
  expect "client is confidential" false "$(jq '.isPublic' <<<"$client")"
fi
expect "Pocket ID has exactly 1 client" 1 \
  "$(api GET '/api/oidc/clients?pagination[limit]=100' | jq '.pagination.totalItems')"

# Client authentication at the introspection endpoint: 200 with the right secret, 401 otherwise.
secret_header="$work/client-auth"
(umask 077 && printf 'Authorization: Basic %s\n' \
  "$(printf '%s:%s' "$OIDC_CLIENT_ID" "$(read_state oidc-client-secret)" | base64 -w0)" >"$secret_header")
expect "client secret from .state/ is accepted" 200 \
  "$(http_status -H @"$secret_header" --data token=smoke "$POCKET_ID_LOCAL/api/oidc/introspect")"
expect "a wrong client secret is rejected" 401 \
  "$(http_status -u "$OIDC_CLIENT_ID:wrong-secret" --data token=smoke "$POCKET_ID_LOCAL/api/oidc/introspect")"
expect ".state/oidc-client.env has the client id" 1 \
  "$(grep -c "^BRINKETASK_OIDC_CLIENT_ID=$OIDC_CLIENT_ID\$" "$STATE_DIR/oidc-client.env" || true)"
expect ".state/ and its files are private (0700/0600)" "700 0" \
  "$(stat -c %a "$STATE_DIR") $(find "$STATE_DIR" -type f ! -perm 600 | wc -l)"

expect "seed.sh printed 2 one-time login links" 2 \
  "$(grep -c "$POCKET_ID_URL/lc/<redacted>" "$work/seed1.log" || true)"

# Every listener on the published ports must be bound to 127.0.0.1.
listeners=$(ss -ltnH | awk '{print $4}' | grep -E ":(${APP_PORT}|${POCKET_ID_PORT})\$" | sort -u || true)
printf '      listeners on %s/%s: %s\n' "$APP_PORT" "$POCKET_ID_PORT" "$(paste -sd' ' <<<"$listeners")"
expect "port $APP_PORT listens on 127.0.0.1" 1 "$(grep -cx "127.0.0.1:${APP_PORT}" <<<"$listeners" || true)"
expect "port $POCKET_ID_PORT listens on 127.0.0.1" 1 \
  "$(grep -cx "127.0.0.1:${POCKET_ID_PORT}" <<<"$listeners" || true)"
expect "no non-loopback listener on $APP_PORT/$POCKET_ID_PORT" 0 \
  "$(grep -cvE "^127\.0\.0\.1:(${APP_PORT}|${POCKET_ID_PORT})\$" <<<"$listeners" || true)"

printf '\n### seed.sh (second run)\n'
before=$(snapshot)
run_seed "$work/seed2.log"
after=$(snapshot)
printf '\n### Assertions after the second seed.sh run\n'
expect "second seed.sh run kept the same users, groups, clients and secrets" "$before" "$after"
expect "second seed.sh run reported no changes" 0 \
  "$(grep -cE 'created|updated|installed|removed' "$work/seed2.log" || true)"
printf '      %s\n' "$(jq -c '{users: (.users | length), groups: (.groups | length), clients: (.clients | length), secrets: (.secrets | length)}' <<<"$after")"

# State-loss guard: with both volumes present, hide one secret at a time; up.sh must fail, name
# the file, and leave .state/ and the containers untouched. (--skip-build: the image is loaded.)
state_fingerprint() {
  (cd "$STATE_DIR" && find . -type f -printf '%P %m\n' | sort && sha256sum -- * | sha256sum)
  podman ps --all --filter "pod=$POD" --format '{{.Names}} {{.ID}} {{.State}}' | sort
}
printf '\n### State-loss guard\n'
mkdir -m 700 "$work/hidden"
for secret in postgres-password pocket-id-encryption-key pocket-id-api-key oidc-client-secret; do
  mv -- "$STATE_DIR/$secret" "$work/hidden/$secret"
  before=$(state_fingerprint)
  status=0
  "$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
  after=$(state_fingerprint)
  mv -- "$work/hidden/$secret" "$STATE_DIR/$secret"
  sed 's/^/      | /' "$work/guard.log"
  expect "up.sh fails without .state/$secret" 1 "$status"
  expect "up.sh names the missing .state/$secret" 1 \
    "$(grep -c "missing or empty secret: dev/testenv/.state/$secret " "$work/guard.log" || true)"
  expect "up.sh without .state/$secret changed nothing" "$before" "$after"
done
# An empty file counts as missing.
cp -p -- "$STATE_DIR/pocket-id-encryption-key" "$work/hidden/pocket-id-encryption-key"
: >"$STATE_DIR/pocket-id-encryption-key"
status=0
"$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
mv -- "$work/hidden/pocket-id-encryption-key" "$STATE_DIR/pocket-id-encryption-key"
expect "up.sh fails with an empty .state/pocket-id-encryption-key" 1 "$status"
before=$(state_fingerprint)
status=0
"$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
sed 's/^/      | /' "$work/guard.log"
expect "up.sh succeeds once the secrets are restored" 0 "$status"
expect "the restored up.sh run kept .state/ and the containers" "$before" "$(state_fingerprint)"
expect "BrinkeTask /healthz answers 200 after the restored up.sh run" 200 "$(http_status "$APP_LOCAL/healthz")"

# Volume lookup errors: `podman volume exists` exits 1 when the volume is absent and another
# status (e.g. 125) on a Podman error. A failed lookup must not count as "absent": with a secret
# missing, up.sh would then generate a replacement for it next to the existing volume. A podman
# wrapper first on PATH makes every volume lookup fail with 125; up.sh must stop, name the volume
# and the status, and leave .state/ and the containers untouched.
printf '\n### Volume lookup error\n'
mkdir -m 700 "$work/shim"
cat >"$work/shim/podman" <<SHIM
#!/usr/bin/env bash
if [[ \${1-} == volume && \${2-} == exists ]]; then
  echo 'Error: injected failure (smoke.sh)' >&2
  exit 125
fi
exec $(printf '%q' "$(command -v podman)") "\$@"
SHIM
chmod 700 "$work/shim/podman"
mv -- "$STATE_DIR/pocket-id-encryption-key" "$work/hidden/pocket-id-encryption-key"
before=$(state_fingerprint)
status=0
PATH="$work/shim:$PATH" "$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
after=$(state_fingerprint)
mv -- "$work/hidden/pocket-id-encryption-key" "$STATE_DIR/pocket-id-encryption-key"
sed 's/^/      | /' "$work/guard.log"
expect "up.sh fails when a volume lookup fails with status 125" 1 "$status"
expect "up.sh names the volume and the status" 1 \
  "$(grep -c "volume $DB_VOLUME exists: .* status 125\$" "$work/guard.log" || true)"
expect "up.sh with a failed volume lookup generated nothing" 0 \
  "$(grep -c 'generating' "$work/guard.log" || true)"
expect "up.sh with a failed volume lookup changed nothing" "$before" "$after"

# Pocket ID version guard: a volume recorded for another version, or with no recorded version
# (created before up.sh recorded it), must make up.sh stop before changing anything.
printf '\n### Pocket ID version guard\n'
cp -p -- "$STATE_DIR/pocket-id-version" "$work/hidden/pocket-id-version"
for recorded in v0.0.0-smoke ""; do
  if [[ -n $recorded ]]; then
    printf '%s\n' "$recorded" >"$STATE_DIR/pocket-id-version"
  else
    rm -f -- "$STATE_DIR/pocket-id-version"
  fi
  before=$(state_fingerprint)
  status=0
  "$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
  after=$(state_fingerprint)
  sed 's/^/      | /' "$work/guard.log"
  label=${recorded:-"no recorded version"}
  expect "up.sh fails on a Pocket ID volume with $label" 1 "$status"
  expect "up.sh names the version change and reset.sh ($label)" 2 \
    "$(grep -cE "Pocket ID version changed|reset\.sh --yes" "$work/guard.log" || true)"
  expect "up.sh with $label changed nothing" "$before" "$after"
done
cp -p -- "$work/hidden/pocket-id-version" "$STATE_DIR/pocket-id-version"
rm -f -- "$work/hidden/pocket-id-version"
status=0
"$TESTENV_DIR/up.sh" --skip-build >"$work/guard.log" 2>&1 || status=$?
expect "up.sh succeeds again with the recorded version restored" 0 "$status"
expect "BrinkeTask /healthz answers 200 after the version guard checks" 200 "$(http_status "$APP_LOCAL/healthz")"

echo
if ((failures > 0)); then
  echo "SMOKE TEST FAILED: $failures check(s) failed"
  exit 1
fi
echo "SMOKE TEST PASSED"
