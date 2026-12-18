#!/usr/bin/env bash
# Rolls one release out to the nodes, one node at a time. Stops at the first node that does not
# come back healthy: that node goes back to the release it was running (deploy/node/update.sh)
# and the nodes after it are not touched.
#
#   deploy/rollout.sh <commit sha>
#
# Rolling back is the same command with an earlier SHA.
#
#   DEPLOY_NODES       SSH destinations of the nodes, in rollout order, separated by whitespace
#   IMAGE_REPOSITORY   where CI pushed the images of that commit, e.g. ghcr.io/pebble-garden
#   DEPLOY_SSH_CONFIG  optional: an ssh_config file to use instead of your own (CI sets it)
#
# On each node the SSH user needs `docker compose` and a ~/pebble directory holding the node's
# .env (docs/DEPLOY.md).
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

die() {
  echo "rollout: $*" >&2
  exit 1
}

sha=${1:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || die "usage: deploy/rollout.sh <full commit sha>"
[[ ${IMAGE_REPOSITORY:-} =~ ^[a-z0-9._:/-]+$ ]] || die "IMAGE_REPOSITORY must be set, e.g. ghcr.io/pebble-garden"
# -d '' reads to the end of the value, so a list written one node per line works too.
IFS=$' \t\n' read -r -d '' -a nodes <<< "${DEPLOY_NODES:-}" || true
((${#nodes[@]} > 0)) || die "DEPLOY_NODES must list at least one node"

api_image=$IMAGE_REPOSITORY/pebble-api:$sha
web_image=$IMAGE_REPOSITORY/pebble-web:$sha

ssh_options=(-o BatchMode=yes -o ConnectTimeout=15)
[[ -z ${DEPLOY_SSH_CONFIG:-} ]] || ssh_options+=(-F "$DEPLOY_SSH_CONFIG")

on() {
  local node=$1
  shift
  # shellcheck disable=SC2029  # the remote command line is put together here on purpose
  ssh "${ssh_options[@]}" "$node" "$@"
}

# The release a node runs, read from the Compose file the last rollout left on it.
release_on() {
  on "$1" cat pebble/compose.yaml < /dev/null 2> /dev/null | sed -n 's|^ *image: .*/pebble-api:||p'
}

# The node's Compose file with this release's images written in.
compose_file() {
  sed -e "s|\${API_IMAGE}|$api_image|" -e "s|\${WEB_IMAGE}|$web_image|" "$here/node/compose.yaml"
}

update() {
  compose_file | on "$1" 'cat > pebble/compose.yaml.next' &&
    on "$1" bash -s < "$here/node/update.sh"
}

# Every node is checked before the first one is touched, so a node that is switched off fails
# the rollout while all of them still run the same release.
echo "Rolling out $sha to ${nodes[*]}"
previous=()
for node in "${nodes[@]}"; do
  on "$node" test -f pebble/.env < /dev/null ||
    die "$node cannot be reached, or has no ~/pebble/.env. Nothing was changed."
  release=$(release_on "$node" || true)
  previous+=("$release")
  echo "  $node runs ${release:-nothing yet}"
done

for i in "${!nodes[@]}"; do
  echo "==> ${nodes[i]}"
  if ! update "${nodes[i]}"; then
    updated=${nodes[*]:0:i}
    untouched=${nodes[*]:i+1}
    {
      echo
      echo "Rollout of $sha stopped at ${nodes[i]}."
      echo "  updated:   ${updated:-none}"
      echo "  failed:    ${nodes[i]} (was on ${previous[i]:-nothing})"
      echo "  untouched: ${untouched:-none}"
      [[ -z ${previous[i]} ]] ||
        echo "To put every node on the previous release: deploy/rollout.sh ${previous[i]}"
    } >&2
    exit 1
  fi
done
echo "Rolled out $sha to ${nodes[*]}"
