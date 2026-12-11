#!/usr/bin/env bash
# Shows the state of the test environment pod and its containers, and probes the published
# endpoints. Exits non-zero if the pod is missing or an endpoint does not answer 200.
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_rootless_podman
require_commands curl

failures=0

if podman_exists pod "$POD"; then
  podman pod ps --filter "name=^${POD}\$" --format 'Pod {{.Name}}: {{.Status}}'
  podman ps --all --filter "pod=$POD" --format '  {{.Names}}: {{.Status}} ({{.Image}})'
else
  echo "Pod $POD: does not exist (run up.sh)"
  failures=$((failures + 1))
fi

probe() {
  local label=$1 url=$2 code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url" || true)
  printf '%-28s %s -> %s\n' "$label" "$url" "${code:-000}"
  [[ $code == 200 ]] || failures=$((failures + 1))
}

echo "Endpoints:"
probe "BrinkeTask liveness" "$APP_LOCAL/livez"
probe "BrinkeTask readiness" "$APP_LOCAL/healthz"
probe "Pocket ID OIDC discovery" "$POCKET_ID_LOCAL/.well-known/openid-configuration"

if ((failures > 0)); then
  echo "Status: NOT OK ($failures problem(s))"
  exit 1
fi
echo "Status: OK"
