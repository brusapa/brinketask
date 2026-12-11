#!/usr/bin/env bash
# Stops and removes the test environment pod and its containers. Volumes (database, Pocket ID
# data) and the generated secrets in .state/ are kept, so up.sh brings everything back as it was.
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_rootless_podman

if podman_exists pod "$POD"; then
  log "stopping and removing pod $POD (volumes are kept)"
  podman pod rm --force --time 20 "$POD" >/dev/null
else
  log "pod $POD does not exist; nothing to do"
fi
