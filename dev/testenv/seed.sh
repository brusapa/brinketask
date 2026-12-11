#!/usr/bin/env bash
# Provisions the test data in Pocket ID through its admin REST API, idempotently:
#   - group "brinketask";
#   - user "alice" (member of the group) and user "bob" (not a member);
#   - confidential OIDC client "brinketask-test" with PKCE and the BrinkeTask callback URL;
# writes the client credentials to .state/oidc-client.env and prints one-time login links so a
# human can sign in and register a passkey.
#
# Usage: seed.sh [--no-links]
#   --no-links  do not create one-time login links
#
# Authenticates with the static API key (STATIC_API_KEY) that up.sh generated. Endpoints are
# documented in README.md ("Pocket ID admin API").
set -euo pipefail

# shellcheck source=dev/testenv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

links=true
for arg in "$@"; do
  case $arg in
    --no-links) links=false ;;
    -h | --help)
      sed -n '2,13s/^# \{0,1\}//p' "$0"
      exit 0
      ;;
    *) die "unknown argument: $arg (see --help)" ;;
  esac
done

require_commands curl jq

# Lifetime of the one-time login links.
readonly LINK_TTL=1h

pocket_id_api_init
read_state oidc-client-secret >/dev/null # fail early if it is missing
# No secret may appear in a process's arguments (they are visible to every local user): jq reads
# the client secret from its file with --rawfile, and api() sends request bodies on stdin.
readonly CLIENT_SECRET_FILE="$STATE_DIR/oidc-client-secret"
# jq prelude: $secret_file is the raw file content; $secret strips the trailing newline.
# shellcheck disable=SC2016 # a jq expression, not a shell one
readonly JQ_SECRET='($secret_file | rtrimstr("\n")) as $secret'

# --- Group --------------------------------------------------------------------------------------

ensure_group() {
  local name=$1 friendly_name=$2 id
  id=$(api GET "/api/user-groups?search=$name&pagination[limit]=100" |
    jq -r --arg name "$name" '.data[] | select(.name == $name) | .id')
  if [[ -z $id ]]; then
    id=$(api POST /api/user-groups \
      "$(jq -nc --arg name "$name" --arg friendly "$friendly_name" '{name: $name, friendlyName: $friendly}')" |
      jq -r .id)
    log "group $name: created"
  else
    log "group $name: exists"
  fi
  printf '%s\n' "$id"
}

# --- Users --------------------------------------------------------------------------------------

# ensure_user USERNAME FIRST_NAME GROUP_ID... -> prints the user id. The user's groups are set to
# exactly the given ones.
ensure_user() {
  local username=$1 first_name=$2
  shift 2
  local groups id current wanted
  groups=$(printf '%s\n' "$@" | jq -R . | jq -sc 'map(select(. != "")) | sort')
  id=$(api GET "/api/users?search=$username&pagination[limit]=100" |
    jq -r --arg u "$username" '.data[] | select(.username == $u) | .id')
  if [[ -z $id ]]; then
    id=$(api POST /api/users "$(jq -nc --arg u "$username" --arg f "$first_name" \
      --argjson groups "$groups" '{
        username: $u, firstName: $f, lastName: "Test", displayName: ($f + " Test"),
        email: ($u + "@example.com"), emailVerified: true, userGroupIds: $groups
      }')" | jq -r .id)
    log "user $username: created"
  else
    log "user $username: exists"
  fi

  current=$(api GET "/api/users/$id/groups" | jq -c '[.[].id] | sort')
  wanted=$groups
  if [[ $current != "$wanted" ]]; then
    api PUT "/api/users/$id/user-groups" "{\"userGroupIds\": $wanted}" >/dev/null
    log "user $username: groups updated"
  fi
  printf '%s\n' "$id"
}

# --- OIDC client --------------------------------------------------------------------------------

# Settings enforced on the client. It is NOT restricted to the group on the Pocket ID side: bob
# must be able to sign in so that BrinkeTask itself rejects him (403) based on the groups claim.
client_settings() {
  jq -nc --arg name "$OIDC_CLIENT_NAME" --arg redirect "$OIDC_REDIRECT_URI" '{
    name: $name,
    callbackURLs: [$redirect],
    logoutCallbackURLs: [],
    isPublic: false,
    pkceEnabled: true,
    isGroupRestricted: false,
    requiresReauthentication: false,
    skipConsent: false
  }'
}

ensure_client() {
  local settings current secrets prefix
  settings=$(client_settings)
  current=$(api_get_optional "/api/oidc/clients/$OIDC_CLIENT_ID")
  if [[ -z $current ]]; then
    current=$(api POST /api/oidc/clients "$(jq -c --arg id "$OIDC_CLIENT_ID" '. + {id: $id}' <<<"$settings")")
    log "client $OIDC_CLIENT_ID: created"
  else
    # Compare only the enforced fields; replace the settings when any of them drifted. Pocket ID
    # v2 updates a client with PUT (fields left out are reset to their defaults; the client
    # secrets are not part of the update and are kept).
    if [[ $(jq -n --argjson want "$settings" --argjson have "$current" \
      '$want | to_entries | all(.value == $have[.key])') != true ]]; then
      api PUT "/api/oidc/clients/$OIDC_CLIENT_ID" "$settings" >/dev/null
      log "client $OIDC_CLIENT_ID: settings updated"
    else
      log "client $OIDC_CLIENT_ID: exists"
    fi
  fi

  # The client secret is generated by up.sh (.state/oidc-client-secret). Pocket ID only returns a
  # secret's first characters afterwards, so the secret is identified by that prefix: keep exactly
  # one secret whose prefix matches ours.
  secrets=$(api GET "/api/oidc/clients/$OIDC_CLIENT_ID/secrets")
  prefix=$(jq -r --rawfile secret_file "$CLIENT_SECRET_FILE" "$JQ_SECRET"' |
    [.[] | select(.prefix as $p | $secret | startswith($p))] | first | .prefix // empty' <<<"$secrets")
  if [[ -z $prefix ]]; then
    api POST "/api/oidc/clients/$OIDC_CLIENT_ID/secrets" \
      "$(jq -nc --rawfile secret_file "$CLIENT_SECRET_FILE" "$JQ_SECRET"' | {secret: $secret}')" >/dev/null
    log "client $OIDC_CLIENT_ID: secret from .state/oidc-client-secret installed"
    secrets=$(api GET "/api/oidc/clients/$OIDC_CLIENT_ID/secrets")
  fi
  local stale
  for stale in $(jq -r --rawfile secret_file "$CLIENT_SECRET_FILE" "$JQ_SECRET"' |
    .[] | select(.prefix as $p | ($secret | startswith($p)) | not) | .id' <<<"$secrets"); do
    api DELETE "/api/oidc/clients/$OIDC_CLIENT_ID/secrets/$stale" >/dev/null
    log "client $OIDC_CLIENT_ID: removed a secret not generated by up.sh"
  done

  # The here-document reaches cat on standard input, not through process arguments.
  local client_secret
  client_secret=$(read_state oidc-client-secret)
  cat >"$STATE_DIR/oidc-client.env" <<EOF
BRINKETASK_OIDC_ISSUER=$POCKET_ID_URL
BRINKETASK_OIDC_CLIENT_ID=$OIDC_CLIENT_ID
BRINKETASK_OIDC_CLIENT_SECRET=$client_secret
BRINKETASK_OIDC_REDIRECT_URI=$OIDC_REDIRECT_URI
BRINKETASK_OIDC_ALLOWED_GROUP=$ALLOWED_GROUP
EOF
  chmod 600 "$STATE_DIR/oidc-client.env"
}

# --- Main ---------------------------------------------------------------------------------------

group_id=$(ensure_group "$ALLOWED_GROUP" BrinkeTask)
alice_id=$(ensure_user alice Alice "$group_id")
bob_id=$(ensure_user bob Bob)
ensure_client
log "client credentials written to .state/oidc-client.env"

print_link() {
  local user=$1 id=$2 token
  token=$(api POST "/api/users/$id/one-time-access-token" "{\"ttl\": \"$LINK_TTL\"}" | jq -r .token)
  printf '  %-5s %s/lc/%s\n' "$user" "$POCKET_ID_URL" "$token"
}

if $links; then
  echo
  echo "One-time login links (valid for $LINK_TTL; open them through the SSH tunnel, then add a passkey):"
  print_link alice "$alice_id"
  print_link bob "$bob_id"
fi
