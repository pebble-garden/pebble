# shellcheck shell=bash
# What the commands of this image share. Sourced, never run.
#
# Every service of ../compose.yaml that uses this image gets the machine's identity and the
# cluster's shape from its environment:
#
#   NODE_NAME     this machine's name in the cluster
#   NODE_ADDRESS  its address on the cluster network, where the other machines reach it
#   VOTERS        the etcd members, as etcd writes them: name=http://address:2380,...

log() {
  echo "$(date -u +%FT%TZ) $*"
}

die() {
  log "error: $*" >&2
  exit 1
}

require() {
  local name
  for name in "$@"; do
    [[ -n ${!name:-} ]] || die "$name is not set"
  done
}

# The voters' addresses, one per line.
voter_addresses() {
  tr ',' '\n' <<< "$VOTERS" | sed -E 's|^[^=]+=https?://([^:/]+):[0-9]+$|\1|'
}

# Whether this machine votes. A machine may lead exactly when it votes: the always-on servers.
votes() {
  tr ',' '\n' <<< "$VOTERS" | grep -q "^$NODE_NAME="
}

# Patroni's REST API on this machine.
patroni_url() {
  echo "http://$NODE_ADDRESS:8008"
}

# Whether this machine's Postgres is the cluster's leader.
leads() {
  curl -sf -o /dev/null --max-time 3 "$(patroni_url)/primary"
}
