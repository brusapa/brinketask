#!/usr/bin/env bash
# Creates (or updates) and starts the test environment: a rootless Podman pod with PostgreSQL,
# a test Pocket ID and BrinkeTask, published only on 127.0.0.1. Safe to run repeatedly.
#
# Usage: up.sh [--skip-build]
#   --skip-build  reuse the brinketask:dev image already loaded in Podman instead of building it
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

skip_build=false
for arg in "$@"; do
  case $arg in
    --skip-build) skip_build=true ;;
    -h | --help)
      sed -n '2,7s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *) die "unknown argument: $arg (see --help)" ;;
  esac
done

require_rootless_podman
require_commands openssl curl sha256sum

# --- Secrets ------------------------------------------------------------------------------------

# Generated once into .state/ (git-ignored, directory 0700, files 0600) and reused afterwards.
generate_secret() {
  local name=$1
  shift
  local file="$STATE_DIR/$name"
  if [[ ! -s $file ]]; then
    log "generating $name"
    openssl rand "$@" >"$file.tmp"
    mv "$file.tmp" "$file"
  fi
}

# Secrets each volume was initialised with (or depends on). If a volume exists, these files must
# exist and be non-empty: generating replacements would lock the app out of the database
# (postgres-password) or leave Pocket ID with data it cannot decrypt (pocket-id-encryption-key),
# and the API key and client secret are part of the same Pocket ID state.
declare -A VOLUME_SECRETS=(
  ["$DB_VOLUME"]="postgres-password"
  ["$POCKET_ID_VOLUME"]="pocket-id-encryption-key pocket-id-api-key oidc-client-secret"
)

# Refuses to continue, before anything is generated or rewritten, when an existing volume's
# secret is missing or empty. A failed volume lookup (a Podman error, not "absent") also stops
# the script here, in podman_exists: it must not be mistaken for a fresh start.
check_volume_secrets() {
  local volume name missing=()
  for volume in "${VOLUMES[@]}"; do
    podman_exists volume "$volume" || continue
    for name in ${VOLUME_SECRETS[$volume]}; do
      [[ -s $STATE_DIR/$name ]] || missing+=("dev/testenv/.state/$name (needed by volume $volume)")
    done
  done
  if ((${#missing[@]} > 0)); then
    printf 'ERROR: missing or empty secret: %s\n' "${missing[@]}" >&2
    die "restore the missing file(s) from a backup, or run reset.sh --yes to start over (deletes all test data)"
  fi
}

# Pocket ID migrates its data volume forward on start and cannot run on data written by a newer
# version, so the volume is tied to the version that created it: .state/pocket-id-version records
# it, and up.sh refuses, before changing anything, to start another version on that volume. (A
# volume without the record predates it; it was created by Pocket ID v3.0.0.)
readonly POCKET_ID_VERSION_FILE="$STATE_DIR/pocket-id-version"

check_pocket_id_version() {
  podman_exists volume "$POCKET_ID_VOLUME" || return 0
  local recorded=""
  [[ -s $POCKET_ID_VERSION_FILE ]] && recorded=$(<"$POCKET_ID_VERSION_FILE")
  [[ $recorded == "$POCKET_ID_VERSION" ]] && return 0
  printf 'ERROR: Pocket ID version changed: volume %s holds data of Pocket ID %s, lib.sh pins %s\n' \
    "$POCKET_ID_VOLUME" "${recorded:-"(unknown, not recorded)"}" "$POCKET_ID_VERSION" >&2
  die "run dev/testenv/reset.sh --yes to start over with $POCKET_ID_VERSION (deletes all test data; up.sh and seed.sh recreate it)"
}

record_pocket_id_version() {
  [[ -s $POCKET_ID_VERSION_FILE && $(<"$POCKET_ID_VERSION_FILE") == "$POCKET_ID_VERSION" ]] && return
  (umask 077 && printf '%s\n' "$POCKET_ID_VERSION" >"$POCKET_ID_VERSION_FILE")
}

ensure_state() {
  check_volume_secrets
  check_pocket_id_version
  # Fail before any state is created or rewritten: node is needed to generate or restore the VAPID key pair.
  if [ ! -s "$STATE_DIR/vapid-private-key" ] || [ ! -s "$STATE_DIR/vapid-public-key" ]; then
    require_commands node
  fi
  umask 077
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"

  # The database password ends up verbatim in DATABASE_URL, so it must be URL-safe (hex).
  generate_secret postgres-password -hex 24
  generate_secret pocket-id-encryption-key -base64 32
  generate_secret pocket-id-api-key -hex 32
  generate_secret oidc-client-secret -hex 32

  local postgres_password
  postgres_password=$(read_state postgres-password)

  # Environment files passed to the containers with --env-file. Rewritten on every run so they
  # always match the secrets and this script.
  cat >"$STATE_DIR/db.env" <<EOF
POSTGRES_DB=brinketask
POSTGRES_USER=brinketask
POSTGRES_PASSWORD=$postgres_password
EOF

  cat >"$STATE_DIR/pocket-id.env" <<EOF
APP_URL=$POCKET_ID_URL
ENCRYPTION_KEY=$(read_state pocket-id-encryption-key)
STATIC_API_KEY=$(read_state pocket-id-api-key)
TRUST_PROXY=false
ANALYTICS_DISABLED=true
VERSION_CHECK_DISABLED=true
ICON_LIBRARY_URL=disabled
LOG_LEVEL=info
EOF

  # Web Push VAPID key pair (P-256), generated once and kept in .state/. Existing browser subscriptions are
  # bound to the public key, so a surviving private key is never replaced: a missing public key is derived from it.
  local vapid_priv="$STATE_DIR/vapid-private-key" vapid_pub="$STATE_DIR/vapid-public-key"
  if [ -s "$vapid_priv" ] && [ -s "$vapid_pub" ]; then
    :
  elif [ ! -s "$vapid_priv" ] && [ -s "$vapid_pub" ]; then
    die "$vapid_pub exists without $vapid_priv; restore the private key or delete both files (existing push subscriptions stop working)"
  else
    require_commands node
    (
      umask 077
      node -e '
        const { generateKeyPairSync, createECDH } = require("node:crypto");
        const fs = require("node:fs");
        const [priv, pub] = process.argv.slice(1);
        const b = (s) => Buffer.from(s, "base64url");
        let d;
        if (fs.existsSync(priv) && fs.statSync(priv).size > 0) {
          d = fs.readFileSync(priv, "utf8").trim();
        } else {
          d = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }).d;
          fs.writeFileSync(priv, d);
        }
        const ecdh = createECDH("prime256v1");
        ecdh.setPrivateKey(b(d));
        fs.writeFileSync(pub, ecdh.getPublicKey().toString("base64url"));
      ' "$vapid_priv" "$vapid_pub"
    )
  fi

  # OIDC login settings; the client itself is created by seed.sh.
  cat >"$STATE_DIR/app.env" <<EOF
DATABASE_URL=postgres://brinketask:$postgres_password@localhost:5432/brinketask
BRINKETASK_PUBLIC_URL=$APP_URL
BRINKETASK_LOG_LEVEL=info
BRINKETASK_OIDC_ISSUER=$POCKET_ID_URL
BRINKETASK_OIDC_CLIENT_ID=$OIDC_CLIENT_ID
BRINKETASK_OIDC_CLIENT_SECRET=$(read_state oidc-client-secret)
BRINKETASK_OIDC_REDIRECT_URI=$OIDC_REDIRECT_URI
BRINKETASK_OIDC_ALLOWED_GROUP=$ALLOWED_GROUP
BRINKETASK_VAPID_PUBLIC_KEY=$(read_state vapid-public-key)
BRINKETASK_VAPID_PRIVATE_KEY=$(read_state vapid-private-key)
BRINKETASK_VAPID_SUBJECT=mailto:test@example.com
EOF
  chmod 600 "$STATE_DIR"/*
}

# --- Images -------------------------------------------------------------------------------------

# The host has faulty RAM: a crash with exit code 139 (SIGSEGV) is retried once.
nix_build_image() {
  local status=0
  nix build "$REPO_ROOT#image" --no-link --print-out-paths || status=$?
  if ((status == 139)); then
    warn "nix build crashed with a segmentation fault; retrying once"
    nix build "$REPO_ROOT#image" --no-link --print-out-paths
  elif ((status != 0)); then
    return "$status"
  fi
}

ensure_app_image() {
  if $skip_build; then
    podman_exists image "$APP_IMAGE" ||
      die "--skip-build given but $APP_IMAGE is not loaded; run up.sh without --skip-build"
    log "reusing the loaded $APP_IMAGE image"
    return
  fi
  require_commands nix
  log "building the app image (nix build .#image)"
  local archive
  archive=$(nix_build_image)
  # Loading takes a while; skip it only when this exact archive was loaded last time AND the
  # image now tagged $APP_IMAGE is still the one it produced (another checkout may have loaded a
  # different build under the same tag). The cache file holds the archive path and the image id.
  local cache="$STATE_DIR/app-image" current_id=""
  if podman_exists image "$APP_IMAGE"; then
    current_id=$(podman image inspect --format '{{.Id}}' "$APP_IMAGE")
  fi
  if [[ -n $current_id && -s $cache && $(<"$cache") == "$archive"$'\n'"$current_id" ]]; then
    log "$APP_IMAGE is up to date"
  else
    log "loading the app image into Podman"
    podman load --quiet --input "$archive" >/dev/null
    current_id=$(podman image inspect --format '{{.Id}}' "$APP_IMAGE")
    printf '%s\n%s\n' "$archive" "$current_id" >"$cache"
  fi
  rm -f -- "$STATE_DIR/app-image-archive" # cache file of earlier versions of this script
}

ensure_image() {
  local image=$1
  if ! podman_exists image "$image"; then
    log "pulling $image"
    podman pull --quiet "$image" >/dev/null
  fi
}

# --- Pod, volumes and containers ----------------------------------------------------------------

config_hash() {
  printf '%s\0' "$@" | sha256sum | cut -d' ' -f1
}

ensure_pod() {
  local args=(
    --publish "127.0.0.1:${APP_PORT}:${APP_PORT}"
    --publish "127.0.0.1:${POCKET_ID_PORT}:${POCKET_ID_PORT}"
  )
  local hash
  hash=$(config_hash "${args[@]}")
  if podman_exists pod "$POD"; then
    if [[ $(podman pod inspect --format "{{index .Labels \"$HASH_LABEL\"}}" "$POD") == "$hash" ]]; then
      return
    fi
    log "pod configuration changed; recreating the pod (volumes are kept)"
    podman pod rm --force "$POD" >/dev/null
  fi
  log "creating pod $POD"
  podman pod create --name "$POD" --label "$LABEL" --label "$HASH_LABEL=$hash" "${args[@]}" >/dev/null
}

ensure_volume() {
  local volume=$1
  if ! podman_exists volume "$volume"; then
    log "creating volume $volume"
    podman volume create --label "$LABEL" "$volume" >/dev/null
  fi
}

# ensure_container NAME IMAGE ENV_FILE [podman create options...]
# Creates the container in the pod, or recreates it when its image, environment file or options
# changed since it was created. Otherwise leaves it alone.
ensure_container() {
  local name=$1 image=$2 env_file=$3
  shift 3
  local image_id hash
  image_id=$(podman image inspect --format '{{.Id}}' "$image")
  hash=$(config_hash "$image" "$image_id" "$(<"$env_file")" "$@")
  if podman_exists container "$name"; then
    if [[ $(podman container inspect --format "{{index .Config.Labels \"$HASH_LABEL\"}}" "$name") == "$hash" ]]; then
      return
    fi
    log "configuration of $name changed; recreating it"
    podman rm --force "$name" >/dev/null
  fi
  log "creating container $name"
  podman create --pod "$POD" --name "$name" --label "$LABEL" --label "$HASH_LABEL=$hash" \
    --env-file "$env_file" --restart unless-stopped "$@" "$image" >/dev/null
}

wait_for_postgres() {
  local waited=0
  # TCP, not the socket: during its first initialisation the image runs a temporary server that
  # only listens on the Unix socket.
  until podman exec "$DB_CONTAINER" pg_isready --quiet --host 127.0.0.1 --username brinketask \
    --dbname brinketask; do
    ((waited >= 90)) && die "PostgreSQL did not become ready; see: podman logs $DB_CONTAINER"
    sleep 2
    waited=$((waited + 2))
  done
}

# --- Main ---------------------------------------------------------------------------------------

ensure_state
ensure_app_image
ensure_image "$POSTGRES_IMAGE"
ensure_image "$POCKET_ID_IMAGE"

ensure_pod
ensure_volume "$DB_VOLUME"
ensure_volume "$POCKET_ID_VOLUME"
record_pocket_id_version

ensure_container "$DB_CONTAINER" "$POSTGRES_IMAGE" "$STATE_DIR/db.env" \
  --volume "$DB_VOLUME:/var/lib/postgresql"

# The v2 image starts as root and chowns /app/data before dropping to uid 1000 with su-exec, which
# needs capabilities. Started directly as 1000:1000 it skips that step; Podman gives it the volume
# (`U`: chowned to the container user, from outside the container).
ensure_container "$POCKET_ID_CONTAINER" "$POCKET_ID_IMAGE" "$STATE_DIR/pocket-id.env" \
  --volume "$POCKET_ID_VOLUME:/app/data:U" --user 1000:1000 \
  --cap-drop ALL --security-opt no-new-privileges

# Same hardening as compose.yaml: read-only root, no capabilities, no privilege escalation.
ensure_container "$APP_CONTAINER" "$APP_IMAGE" "$STATE_DIR/app.env" \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges

# The app exits if the database is unreachable at startup, so PostgreSQL goes first.
log "starting PostgreSQL"
podman start "$DB_CONTAINER" >/dev/null
wait_for_postgres

log "starting Pocket ID and BrinkeTask"
podman start "$POCKET_ID_CONTAINER" "$APP_CONTAINER" >/dev/null

wait_for_http "$POCKET_ID_LOCAL/.well-known/openid-configuration" 120 ||
  die "Pocket ID did not become ready; see: podman logs $POCKET_ID_CONTAINER"
wait_for_http "$APP_LOCAL/healthz" 120 ||
  die "BrinkeTask did not become ready; see: podman logs $APP_CONTAINER"

log "test environment is up"
printf '  BrinkeTask: %s\n  Pocket ID:  %s\n' "$APP_URL" "$POCKET_ID_URL"
printf 'Next: dev/testenv/seed.sh creates the test users and the OIDC client.\n'
