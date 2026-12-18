#!/usr/bin/env bash
# HAProxy on port 5432: the one database address the API and the backup job on this machine use.
# It forwards each connection to whichever voter's Postgres Patroni reports as the leader, and
# when the leader changes it closes every connection to the old one, so clients reconnect and
# reach the new one. Only voters can lead, so they are the only servers listed; the vote-only
# machine has no Postgres and simply stays marked down.
set -euo pipefail
# shellcheck source=common.sh
source /usr/local/lib/pebble/common.sh

require VOTERS

{
  cat << 'EOF'
global
  log stdout format raw local0 info

defaults
  mode tcp
  log global
  timeout connect 3s
  # Pooled and LISTEN connections stay open and idle for a long time.
  timeout client 30m
  timeout server 30m
  timeout check 2s

listen leader
  bind :5432
  # Patroni's REST API answers 200 on /primary only on the leader.
  option httpchk GET /primary
  http-check expect status 200
  default-server inter 2s fall 2 rise 2 on-marked-down shutdown-sessions
  # HAProxy counts every server as up until its checks say otherwise, and only one server leads.
  # While more than one counts as up, as in the first seconds after a start, a connection could
  # reach a replica, so none is accepted.
  tcp-request connection reject if { nbsrv(leader) gt 1 }
EOF
  for address in $(voter_addresses); do
    echo "  server $address $address:5432 check port 8008"
  done
} > /tmp/haproxy.cfg

exec haproxy -W -db -f /tmp/haproxy.cfg
