#!/usr/bin/env bash
# Makes a commit the cluster's current release. Every homelab machine then brings itself to it,
# one machine at a time, and a machine that is asleep does so when it wakes, before it serves
# again (deploy/node/image/keeper.sh). Rolling back is releasing an earlier commit.
#
#   deploy/release.sh <sha>           record the release, then wait until every machine that is
#                                     awake runs it, or until it is taken back
#   deploy/release.sh --print <sha>   only print the release's Compose file, the one a machine
#                                     runs (for setting up a machine)
#
# Run it from a checkout of <sha>: the Compose file and the node image's tag come from there.
#
#   IMAGE_REPOSITORY   where CI pushed the images of that commit, e.g. ghcr.io/pebble-garden
#   DEPLOY_NODES       SSH destinations of homelab machines, separated by whitespace; the first
#                      one that answers records the release
#   DEPLOY_SSH_CONFIG  optional: an ssh_config file to use instead of your own (CI sets it)
#
# On each machine the SSH user needs `docker compose`, and the stack lives in /srv/pebble.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# How long a rollout may take before this script stops waiting for it. The machines carry on.
readonly WAIT_MINUTES=30

die() {
  echo "release: $*" >&2
  exit 1
}

print=false
if [[ ${1:-} == --print ]]; then
  print=true
  shift
fi
sha=${1:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || die "usage: deploy/release.sh [--print] <full commit sha>"
[[ ${IMAGE_REPOSITORY:-} =~ ^[a-z0-9._:/-]+$ ]] || die "IMAGE_REPOSITORY must be set, e.g. ghcr.io/pebble-garden"
[[ $(git -C "$here" rev-parse HEAD) == "$sha" ]] || die "run this from a checkout of $sha"

# The node image is tagged with the git tree id of its directory, so its tag changes only when
# the image does, and a release that leaves it alone restarts no database.
node_tag=$(git -C "$here" rev-parse "HEAD:deploy/node/image")

compose_file() {
  echo "# release $sha"
  sed -e "s|\${API_IMAGE}|$IMAGE_REPOSITORY/pebble-api:$sha|" \
    -e "s|\${WEB_IMAGE}|$IMAGE_REPOSITORY/pebble-web:$sha|" \
    -e "s|\${NODE_IMAGE}|$IMAGE_REPOSITORY/pebble-node:$node_tag|" "$here/node/compose.yaml"
}

if $print; then
  compose_file
  exit
fi

IFS=$' \t\n' read -r -d '' -a nodes <<< "${DEPLOY_NODES:-}" || true
((${#nodes[@]} > 0)) || die "DEPLOY_NODES must list at least one machine"
ssh_options=(-o BatchMode=yes -o ConnectTimeout=15)
[[ -z ${DEPLOY_SSH_CONFIG:-} ]] || ssh_options+=(-F "$DEPLOY_SSH_CONFIG")

# Runs a keeper command on the first machine that answers, with this script's stdin, and exits
# with the command's status. ssh itself exits 255 when it cannot reach a machine.
keeper() {
  local node status
  for node in "${nodes[@]}"; do
    status=0
    # shellcheck disable=SC2029  # the remote command line is put together here on purpose
    ssh "${ssh_options[@]}" "$node" "cd /srv/pebble && docker compose exec -T keeper keeper $*" || status=$?
    ((status == 255)) || return "$status"
  done
  die "none of ${nodes[*]} can be reached"
}

compose_file | keeper release "$sha"
echo "Waiting until every machine that is awake runs $sha"
for ((i = 0; i < WAIT_MINUTES * 6; i++)); do
  outcome=0
  keeper rolled-out "$sha" < /dev/null || outcome=$?
  case $outcome in
    0)
      keeper status < /dev/null
      echo "Every machine that is awake runs $sha. A machine that is asleep updates when it wakes."
      exit 0
      ;;
    2)
      keeper status < /dev/null
      die "$sha is no longer the current release: it did not become ready, and was taken back"
      ;;
  esac
  sleep 10
done
keeper status < /dev/null
die "$sha has not reached every machine after $WAIT_MINUTES minutes. The machines carry on; see the status above."
