#!/usr/bin/env bash
# Deletes the whole test environment: the pod, its volumes (all data in PostgreSQL and Pocket ID)
# and the generated secrets in .state/. The next up.sh starts from scratch.
#
# Usage: reset.sh --yes
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [[ $# -ne 1 || $1 != --yes ]]; then
  cat >&2 <<USAGE
Usage: $0 --yes

Deletes pod $POD, volumes ${VOLUMES[*]}
and the generated secrets in dev/testenv/.state/.
Pass --yes to confirm.
USAGE
  exit 2
fi

require_rootless_podman

"$TESTENV_DIR/down.sh"

for volume in "${VOLUMES[@]}"; do
  if podman volume exists "$volume"; then
    log "removing volume $volume"
    podman volume rm --force "$volume" >/dev/null
  fi
done

if [[ -d $STATE_DIR ]]; then
  log "removing dev/testenv/.state/"
  rm -rf -- "$STATE_DIR"
fi

log "test environment reset"
