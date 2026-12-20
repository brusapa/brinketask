#!/usr/bin/env bash
# Smoke test of the production compose.yaml recipe against the Nix-built OCI image using Docker
# and/or Podman. Runs in an isolated temporary directory on a non-default loopback port so it never
# modifies the repository or interferes with dev/testenv/.
#
# Checks per engine:
#   - OCI image metadata (linux/amd64, UID/GID 10001, OCI labels, no license label, built-in
#     shell-less HEALTHCHECK);
#   - compose.yaml validation and startup of PostgreSQL 18 + BrinkeTask with file-based secrets;
#   - /livez returns 200 {"status":"ok"};
#   - /healthz returns 200 with database=ok and scheduler=ok (proving migrations + VAPID file);
#   - /api/v1/meta returns name=BrinkeTask and the expected version;
#   - / serves the SPA;
#   - /bin/brinketask --healthcheck exits 0 inside the distroless container (and the engine's
#     native healthcheck reports healthy);
#   - none of the throwaway secrets appear in the app container logs;
#   - clean teardown removes all temporary containers, volumes, networks, and files.
#
# Modes (--engine):
#   docker            run compose.yaml end-to-end with Docker Compose (used in CI)
#   podman            run compose.yaml end-to-end with Podman Compose
#   docker-shared-net validate compose.yaml with Docker Compose config and run the exact same
#                     containers/secrets sharing one container netns (for hosts whose firewall
#                     drops Docker bridge forwarding)
#   both              run both docker and podman (default)
#
# Usage: dev/compose-smoke.sh [--engine docker|podman|docker-shared-net|both] [--skip-build]
#                             [--image-archive PATH] [--port PORT]
#                             [--expected-version VER] [--expect-revision SHA]
set -euo pipefail
shopt -s inherit_errexit

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
readonly REPO_ROOT

engine_mode=both
skip_build=false
image_archive=""
host_port=18080
expected_version=""
expect_revision=""

log() { printf '==> %s\n' "$*" >&2; }
pass() { printf 'PASS  %s\n' "$*"; }
die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

while (($# > 0)); do
  case $1 in
    --engine)
      (($# >= 2)) || die "--engine requires an argument (docker, podman, docker-shared-net, or both)"
      engine_mode=$2
      shift 2
      ;;
    --skip-build)
      skip_build=true
      shift
      ;;
    --image-archive)
      (($# >= 2)) || die "--image-archive requires a path"
      image_archive=$2
      skip_build=true
      shift 2
      ;;
    --port)
      (($# >= 2)) || die "--port requires a port number"
      host_port=$2
      shift 2
      ;;
    --expected-version)
      (($# >= 2)) || die "--expected-version requires a version string"
      expected_version=$2
      shift 2
      ;;
    --expect-revision)
      (($# >= 2)) || die "--expect-revision requires a git commit SHA"
      expect_revision=$2
      shift 2
      ;;
    -h | --help)
      sed -n '2,29s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *)
      die "unknown argument: $1 (see --help)"
      ;;
  esac
done

case $engine_mode in
  docker) engines=(docker) ;;
  podman) engines=(podman) ;;
  docker-shared-net) engines=(docker-shared-net) ;;
  both) engines=(docker podman) ;;
  *) die "invalid --engine value: $engine_mode (expected docker, podman, docker-shared-net, or both)" ;;
esac

if ! [[ $host_port =~ ^[0-9]+$ ]] || ((host_port < 1 || host_port > 65535)); then
  die "invalid --port: $host_port"
fi

for cmd in curl jq openssl node; do
  command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
done

if [[ -z $expected_version ]]; then
  expected_version=$(jq -r '.version' "$REPO_ROOT/package.json")
fi
[[ -n $expected_version && $expected_version != null ]] || die "could not determine expected version"

if [[ -z $image_archive ]]; then
  if [[ $skip_build == false ]]; then
    command -v nix >/dev/null 2>&1 || die "nix is required unless --image-archive or --skip-build is passed"
    log "building OCI image with nix build .#image"
    image_archive=$(nix build --no-link --print-out-paths "$REPO_ROOT#image")
  else
    [[ -e "$REPO_ROOT/result" ]] || die "--skip-build requested but $REPO_ROOT/result does not exist"
    image_archive=$(readlink -f "$REPO_ROOT/result")
  fi
fi
[[ -r $image_archive ]] || die "image archive not readable: $image_archive"

# Active cleanup state for the trap (tears down any running smoke project before removing temp dir).
ACTIVE_WORK_DIR=""
ACTIVE_PROJECT=""
ACTIVE_COMPOSE_CMD=()
ACTIVE_DOCKER_CONTAINERS=()

teardown_active() {
  if ((${#ACTIVE_DOCKER_CONTAINERS[@]} > 0)); then
    log "removing temporary Docker containers (${ACTIVE_DOCKER_CONTAINERS[*]})"
    docker rm -fv "${ACTIVE_DOCKER_CONTAINERS[@]}" >/dev/null 2>&1 || true
    ACTIVE_DOCKER_CONTAINERS=()
  fi
  if [[ -n $ACTIVE_PROJECT && -n $ACTIVE_WORK_DIR && ${#ACTIVE_COMPOSE_CMD[@]} -gt 0 ]]; then
    log "tearing down compose project $ACTIVE_PROJECT"
    (cd "$ACTIVE_WORK_DIR" && "${ACTIVE_COMPOSE_CMD[@]}" -p "$ACTIVE_PROJECT" down -v --remove-orphans) >/dev/null 2>&1 || true
    ACTIVE_PROJECT=""
    ACTIVE_COMPOSE_CMD=()
  fi
  if [[ -n $ACTIVE_WORK_DIR && -d $ACTIVE_WORK_DIR ]]; then
    rm -rf -- "$ACTIVE_WORK_DIR"
    ACTIVE_WORK_DIR=""
  fi
}
trap teardown_active EXIT

resolve_compose_cmd() {
  local engine=$1
  if [[ $engine == docker ]]; then
    command -v docker >/dev/null 2>&1 || die "docker not found"
    if docker compose version >/dev/null 2>&1; then
      ACTIVE_COMPOSE_CMD=(docker compose)
    elif command -v docker-compose >/dev/null 2>&1; then
      ACTIVE_COMPOSE_CMD=(docker-compose)
    else
      die "neither 'docker compose' nor 'docker-compose' is available"
    fi
  else
    command -v podman >/dev/null 2>&1 || die "podman not found"
    if command -v podman-compose >/dev/null 2>&1; then
      ACTIVE_COMPOSE_CMD=(podman-compose)
    elif podman compose version >/dev/null 2>&1; then
      ACTIVE_COMPOSE_CMD=(podman compose)
    else
      die "neither 'podman-compose' nor 'podman compose' is available"
    fi
  fi
}

assert_eq() {
  local desc=$1 expected=$2 actual=$3
  if [[ $expected != "$actual" ]]; then
    die "$desc (expected: $expected, got: $actual)"
  fi
  pass "$desc"
}

inspect_oci_image() {
  local engine=$1 image_ref=$2 info
  info=$("$engine" image inspect "$image_ref")

  assert_eq "[$engine] image OS is linux" "linux" "$(jq -r '.[0].Os' <<<"$info")"
  assert_eq "[$engine] image arch is amd64" "amd64" "$(jq -r '.[0].Architecture' <<<"$info")"
  assert_eq "[$engine] image user is 10001:10001" "10001:10001" "$(jq -r '.[0].Config.User' <<<"$info")"
  assert_eq "[$engine] label title" "BrinkeTask" "$(jq -r '.[0].Config.Labels["org.opencontainers.image.title"]' <<<"$info")"
  assert_eq "[$engine] label source" "https://github.com/brusapa/brinketask" "$(jq -r '.[0].Config.Labels["org.opencontainers.image.source"]' <<<"$info")"
  assert_eq "[$engine] label version" "$expected_version" "$(jq -r '.[0].Config.Labels["org.opencontainers.image.version"]' <<<"$info")"
  assert_eq "[$engine] label licenses" "AGPL-3.0-or-later" "$(jq -r '.[0].Config.Labels["org.opencontainers.image.licenses"] // "null"' <<<"$info")"
  assert_eq "[$engine] built-in shell-less healthcheck" '["CMD","/bin/brinketask","--healthcheck"]' \
    "$(jq -c '.[0].Config.Healthcheck.Test // .[0].Healthcheck.Test' <<<"$info")"

  if [[ -n $expect_revision ]]; then
    assert_eq "[$engine] label revision" "$expect_revision" \
      "$(jq -r '.[0].Config.Labels["org.opencontainers.image.revision"] // "null"' <<<"$info")"
  fi
}

wait_for_healthz() {
  local url=$1 timeout=$2 waited=0 body=""
  while ((waited < timeout)); do
    if body=$(curl --silent --fail --max-time 5 "$url" 2>/dev/null); then
      if jq -e '.status == "ok" and .checks.database.status == "ok" and .checks.scheduler.status == "ok" and (.checks.scheduler.lastTickAt != null)' >/dev/null 2>&1 <<<"$body"; then
        printf '%s' "$body"
        return 0
      fi
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

generate_smoke_workspace() {
  local db_host=$1 image_ref=$2
  ACTIVE_WORK_DIR=$(umask 077 && mktemp -d)
  cp "$REPO_ROOT/compose.yaml" "$ACTIVE_WORK_DIR/compose.yaml"
  mkdir -m 0700 "$ACTIVE_WORK_DIR/secrets"

  SMOKE_PG_PW=$(openssl rand -hex 24)
  SMOKE_OIDC_SECRET=$(openssl rand -hex 24)

  # Generate VAPID keys with the exact Node.js built-in snippet documented in docs/deployment.md.
  local vapid_json
  vapid_json=$(node -e '
    const crypto = require("node:crypto");
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const raw = ecdh.getPrivateKey();
    const priv = raw.length < 32 ? Buffer.concat([Buffer.alloc(32 - raw.length), raw]) : raw;
    process.stdout.write(JSON.stringify({
      pub: ecdh.getPublicKey().toString("base64url"),
      priv: priv.toString("base64url"),
    }));
  ')
  SMOKE_VAPID_PUB=$(jq -r '.pub' <<<"$vapid_json")
  SMOKE_VAPID_PRIV=$(jq -r '.priv' <<<"$vapid_json")

  printf '%s\n' "$SMOKE_PG_PW" >"$ACTIVE_WORK_DIR/secrets/postgres_password"
  printf 'postgres://brinketask:%s@%s:5432/brinketask\n' "$SMOKE_PG_PW" "$db_host" >"$ACTIVE_WORK_DIR/secrets/database_url"
  printf '%s\n' "$SMOKE_OIDC_SECRET" >"$ACTIVE_WORK_DIR/secrets/oidc_client_secret"
  printf '%s\n' "$SMOKE_VAPID_PRIV" >"$ACTIVE_WORK_DIR/secrets/vapid_private_key"
  chmod 0444 "$ACTIVE_WORK_DIR"/secrets/*

  cat >"$ACTIVE_WORK_DIR/.env" <<EOF
BRINKETASK_IMAGE=$image_ref
BRINKETASK_HOST_PORT=$host_port
PUBLIC_URL=https://tasks.example.com
OIDC_ISSUER=https://id.example.com
OIDC_CLIENT_ID=brinketask
TRUST_PROXY=127.0.0.1
VAPID_PUBLIC_KEY=$SMOKE_VAPID_PUB
VAPID_SUBJECT=mailto:admin@example.com
LOG_LEVEL=info
EOF
}

verify_running_app() {
  local label=$1 cli=$2 app_container=$3
  local base="http://127.0.0.1:${host_port}"

  local health_body
  if ! health_body=$(wait_for_healthz "$base/healthz" 90); then
    log "[$label] /healthz did not become healthy; dumping app logs"
    "$cli" logs "$app_container" >&2 || true
    die "[$label] timed out waiting for $base/healthz"
  fi
  pass "[$label] /healthz reports database=ok and scheduler=ok"
  printf '       %s\n' "$health_body"

  local livez_body
  livez_body=$(curl --silent --show-error --fail --max-time 5 "$base/livez")
  assert_eq "[$label] /livez reports status=ok" "ok" "$(jq -r '.status' <<<"$livez_body")"

  local meta_body
  meta_body=$(curl --silent --show-error --fail --max-time 5 "$base/api/v1/meta")
  assert_eq "[$label] /api/v1/meta name" "BrinkeTask" "$(jq -r '.name' <<<"$meta_body")"
  assert_eq "[$label] /api/v1/meta version" "$expected_version" "$(jq -r '.version' <<<"$meta_body")"

  curl --silent --show-error --fail --max-time 5 "$base/" | grep -q '<title>BrinkeTask</title>' ||
    die "[$label] SPA index did not contain <title>BrinkeTask</title>"
  pass "[$label] / serves BrinkeTask SPA"

  "$cli" exec "$app_container" /bin/brinketask --healthcheck ||
    die "[$label] /bin/brinketask --healthcheck failed inside app container"
  pass "[$label] /bin/brinketask --healthcheck exits 0 inside distroless container"

  if [[ $cli == podman ]]; then
    podman healthcheck run "$app_container" ||
      die "[$label] native podman healthcheck run failed"
    local hc_status
    hc_status=$(podman inspect --format '{{.State.Health.Status}}' "$app_container")
    assert_eq "[$label] native container health status" "healthy" "$hc_status"
  else
    local waited=0 hc_status=""
    while ((waited < 45)); do
      hc_status=$(docker inspect --format '{{.State.Health.Status}}' "$app_container")
      [[ $hc_status == healthy ]] && break
      sleep 3
      waited=$((waited + 3))
    done
    assert_eq "[$label] native container health status" "healthy" "$hc_status"
  fi

  local logs
  logs=$("$cli" logs "$app_container" 2>&1)
  [[ $logs != *"$SMOKE_PG_PW"* ]] || die "[$label] postgres password leaked to app logs"
  [[ $logs != *"$SMOKE_OIDC_SECRET"* ]] || die "[$label] OIDC client secret leaked to app logs"
  [[ $logs != *"$SMOKE_VAPID_PRIV"* ]] || die "[$label] VAPID private key leaked to app logs"
  pass "[$label] no secrets leaked to app container logs"
}

run_compose_smoke() {
  local engine=$1
  log "=== starting compose smoke test with $engine ==="
  resolve_compose_cmd "$engine"

  local load_out image_ref
  load_out=$("$engine" load <"$image_archive")
  printf '%s\n' "$load_out" >&2
  image_ref=$(sed -n 's/^Loaded image: //p' <<<"$load_out" | tail -n 1)
  [[ -n $image_ref ]] || image_ref="brinketask:dev"

  inspect_oci_image "$engine" "$image_ref"

  ACTIVE_PROJECT="brinketask-smoke-${engine}-$$"
  generate_smoke_workspace "db" "$image_ref"

  log "[$engine] starting compose stack ($ACTIVE_PROJECT) on 127.0.0.1:$host_port"
  (cd "$ACTIVE_WORK_DIR" && "${ACTIVE_COMPOSE_CMD[@]}" -p "$ACTIVE_PROJECT" up -d)

  local app_container
  app_container=$("$engine" ps --filter "label=com.docker.compose.project=$ACTIVE_PROJECT" \
    --filter "label=com.docker.compose.service=app" --format '{{.ID}}' | head -n 1)
  [[ -n $app_container ]] || die "[$engine] could not locate running app container"

  verify_running_app "$engine" "$engine" "$app_container"

  teardown_active
  pass "[$engine] clean teardown complete"
}

run_docker_shared_net_smoke() {
  log "=== starting Docker compose config + shared-netns smoke test ==="
  resolve_compose_cmd docker

  local load_out image_ref
  load_out=$(docker load <"$image_archive")
  printf '%s\n' "$load_out" >&2
  image_ref=$(sed -n 's/^Loaded image: //p' <<<"$load_out" | tail -n 1)
  [[ -n $image_ref ]] || image_ref="brinketask:dev"

  inspect_oci_image docker "$image_ref"

  generate_smoke_workspace "127.0.0.1" "$image_ref"

  (cd "$ACTIVE_WORK_DIR" && "${ACTIVE_COMPOSE_CMD[@]}" config --quiet) ||
    die "[docker] compose.yaml failed compose config validation"
  pass "[docker] compose.yaml passes compose config validation"

  local db_name="brinketask-smoke-docker-db-$$"
  local app_name="brinketask-smoke-docker-app-$$"
  ACTIVE_DOCKER_CONTAINERS=("$app_name" "$db_name")

  docker run -d \
    --name "$db_name" \
    -p "127.0.0.1:${host_port}:8080" \
    -e POSTGRES_DB=brinketask \
    -e POSTGRES_USER=brinketask \
    -e POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password \
    -v "$ACTIVE_WORK_DIR/secrets/postgres_password:/run/secrets/postgres_password:ro" \
    docker.io/library/postgres:18-alpine >/dev/null

  local waited=0
  until docker exec "$db_name" pg_isready -U brinketask -d brinketask >/dev/null 2>&1; do
    ((waited < 45)) || die "[docker] postgres did not become ready"
    sleep 1
    waited=$((waited + 1))
  done
  pass "[docker] PostgreSQL 18 ready with POSTGRES_PASSWORD_FILE"

  docker run -d \
    --name "$app_name" \
    --network "container:$db_name" \
    --read-only \
    --tmpfs /tmp \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    -e DATABASE_URL_FILE=/run/secrets/database_url \
    -e BRINKETASK_PUBLIC_URL=https://tasks.example.com \
    -e BRINKETASK_OIDC_ISSUER=https://id.example.com \
    -e BRINKETASK_OIDC_CLIENT_ID=brinketask \
    -e BRINKETASK_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_client_secret \
    -e BRINKETASK_TRUST_PROXY=127.0.0.1 \
    -e BRINKETASK_VAPID_PUBLIC_KEY="$SMOKE_VAPID_PUB" \
    -e BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/secrets/vapid_private_key \
    -e BRINKETASK_VAPID_SUBJECT=mailto:admin@example.com \
    -v "$ACTIVE_WORK_DIR/secrets/database_url:/run/secrets/database_url:ro" \
    -v "$ACTIVE_WORK_DIR/secrets/oidc_client_secret:/run/secrets/oidc_client_secret:ro" \
    -v "$ACTIVE_WORK_DIR/secrets/vapid_private_key:/run/secrets/vapid_private_key:ro" \
    "$image_ref" >/dev/null

  verify_running_app "docker" docker "$app_name"

  teardown_active
  pass "[docker] clean teardown complete"
}

for engine in "${engines[@]}"; do
  if [[ $engine == docker-shared-net ]]; then
    run_docker_shared_net_smoke
  else
    run_compose_smoke "$engine"
  fi
done

log "all compose smoke checks passed (${engines[*]})"
