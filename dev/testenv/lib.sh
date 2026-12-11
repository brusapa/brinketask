# shellcheck shell=bash disable=SC2034 # the constants are used by the scripts that source this file
# Shared settings and helpers for the test environment scripts. Sourced, not executed.

# Make `set -e` apply inside command substitutions too.
shopt -s inherit_errexit

# Names of the Podman objects. Everything the scripts create carries one of these names.
readonly POD=brinketask-test
readonly DB_CONTAINER=brinketask-test-db
readonly POCKET_ID_CONTAINER=brinketask-test-pocket-id
readonly APP_CONTAINER=brinketask-test-app
readonly DB_VOLUME=brinketask-test-db-data
readonly POCKET_ID_VOLUME=brinketask-test-pocket-id-data
readonly VOLUMES=("$DB_VOLUME" "$POCKET_ID_VOLUME")

# Images. Pocket ID is pinned by version tag and by the digest of its multi-arch index. The version
# is the one of the `pocket-id` package in the targeted nixpkgs release (nixos-26.11: 2.19.3),
# which is what production runs (see DECISIONS.md). up.sh refuses to switch an existing data
# volume to another version; changing it here needs reset.sh.
readonly POSTGRES_IMAGE=docker.io/library/postgres:18-alpine
readonly POCKET_ID_VERSION=v2.19.3
readonly POCKET_ID_DIGEST=sha256:189e03bb73bb86d7108fe81cbe2237c408cff2176b14cd7a39cc12a2ee8b2762
readonly POCKET_ID_IMAGE="ghcr.io/pocket-id/pocket-id:${POCKET_ID_VERSION}@${POCKET_ID_DIGEST}"
readonly APP_IMAGE=localhost/brinketask:dev

# URLs. They are the same for the browser (through the SSH tunnel) and for the containers
# (which share the pod's localhost).
readonly APP_PORT=8080
readonly POCKET_ID_PORT=1411
readonly APP_URL="http://localhost:${APP_PORT}"
readonly POCKET_ID_URL="http://localhost:${POCKET_ID_PORT}"
# The scripts themselves talk to the published ports through the IPv4 loopback address.
readonly APP_LOCAL="http://127.0.0.1:${APP_PORT}"
readonly POCKET_ID_LOCAL="http://127.0.0.1:${POCKET_ID_PORT}"

# Seed data.
readonly OIDC_CLIENT_ID=brinketask-test
readonly OIDC_CLIENT_NAME="BrinkeTask (test)"
readonly OIDC_REDIRECT_URI="${APP_URL}/auth/callback"
readonly ALLOWED_GROUP=brinketask
# Id of the admin user Pocket ID creates for the static API key (listed among the users in v2).
readonly STATIC_API_KEY_USER_ID=00000000-0000-0000-0000-000000000000

# Paths.
TESTENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly TESTENV_DIR
REPO_ROOT="$(cd "$TESTENV_DIR/../.." && pwd)"
readonly REPO_ROOT
readonly STATE_DIR="$TESTENV_DIR/.state"

# Label put on every object, so they are easy to find with `podman ... --filter label=...`.
readonly LABEL=io.brinketask.testenv=1
# Label with a hash of a container's configuration; a container is recreated when it changes.
readonly HASH_LABEL=io.brinketask.testenv.hash

log() { printf '==> %s\n' "$*" >&2; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_commands() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
  done
}

# The test environment must run under rootless Podman: it never touches the host firewall and
# never needs root. Refuse to run otherwise (and never fall back to Docker).
require_rootless_podman() {
  require_commands podman
  [[ $(podman info --format '{{.Host.Security.Rootless}}') == true ]] ||
    die "Podman is not running rootless; run the scripts as an unprivileged user"
}

# podman_exists KIND NAME (KIND: pod, container, volume or image)
# Succeeds if the object exists and fails if it does not. `podman KIND exists` exits 1 only when
# the object is absent; any other status is a Podman error, and treating it as "absent" could make
# a caller create or generate something that replaces existing state, so the script stops instead.
# Call it directly (e.g. in an `if`), not in a command substitution, so that it can exit.
podman_exists() {
  local kind=$1 name=$2 status=0
  podman "$kind" exists "$name" || status=$?
  case $status in
    0) return 0 ;;
    1) return 1 ;;
    *) die "could not check whether $kind $name exists: 'podman $kind exists' exited with status $status" ;;
  esac
}

# Reads a file from the state directory, failing if it does not exist.
read_state() {
  local file="$STATE_DIR/$1"
  [[ -s $file ]] || die "missing dev/testenv/.state/$1; run up.sh first"
  cat "$file"
}

# Waits until a URL answers with HTTP 200, for at most $2 seconds.
wait_for_http() {
  local url=$1 timeout=$2 waited=0
  until [[ $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url" || true) == 200 ]]; do
    ((waited >= timeout)) && return 1
    sleep 2
    waited=$((waited + 2))
  done
}

# --- Pocket ID admin API ------------------------------------------------------------------------

# Prepares the `api` helpers: a private temporary directory (removed on exit) holding the API key
# in a header file, so the key never appears on a command line. Waits until Pocket ID answers.
pocket_id_api_init() {
  API_WORK_DIR=$(umask 077 && mktemp -d)
  # shellcheck disable=SC2064 # expand now: the variable is global and could change later
  trap "rm -rf -- '$API_WORK_DIR'" EXIT
  (umask 077 && printf 'X-API-Key: %s\n' "$(read_state pocket-id-api-key)" >"$API_WORK_DIR/auth-header")
  wait_for_http "$POCKET_ID_LOCAL/.well-known/openid-configuration" 60 ||
    die "Pocket ID is not reachable at $POCKET_ID_LOCAL; run up.sh first"
}

# api METHOD PATH [JSON_BODY] -> prints the response body; fails on any non-2xx status.
# The body is sent to curl on standard input, never as an argument: bodies can carry secrets and
# process arguments are visible to every local user (ps, /proc/PID/cmdline).
api() {
  local method=$1 path=$2 body=${3-} status
  local args=(--silent --show-error --globoff --max-time 30 --request "$method"
    --header @"$API_WORK_DIR/auth-header" --header 'Accept: application/json'
    --output "$API_WORK_DIR/response" --write-out '%{http_code}')
  if [[ -n $body ]]; then
    args+=(--header 'Content-Type: application/json' --data-binary @-)
  fi
  status=$(curl "${args[@]}" "$POCKET_ID_LOCAL$path" <<<"$body")
  if [[ $status != 2?? ]]; then
    printf 'ERROR: %s %s -> HTTP %s\n' "$method" "$path" "$status" >&2
    cat "$API_WORK_DIR/response" >&2
    echo >&2
    return 1
  fi
  cat "$API_WORK_DIR/response"
}

# Like `api GET`, but prints nothing and succeeds when the resource does not exist (404).
api_get_optional() {
  local path=$1 status
  status=$(curl --silent --show-error --globoff --max-time 30 \
    --header @"$API_WORK_DIR/auth-header" --header 'Accept: application/json' \
    --output "$API_WORK_DIR/response" --write-out '%{http_code}' "$POCKET_ID_LOCAL$path")
  case $status in
    200) cat "$API_WORK_DIR/response" ;;
    404) ;;
    *)
      printf 'ERROR: GET %s -> HTTP %s\n' "$path" "$status" >&2
      cat "$API_WORK_DIR/response" >&2
      return 1
      ;;
  esac
}
