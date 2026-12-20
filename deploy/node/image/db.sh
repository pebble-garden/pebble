#!/usr/bin/env bash
# Runs Patroni, which runs this machine's Postgres as the cluster's leader or as a replica of it,
# and moves the leader's role to another machine when the leader's machine fails. The machines
# agree on who leads through etcd.
#
# The first machine to start on an empty cluster creates the database; every other one copies
# the leader's data and then follows it. `bootstrap` below is read only at that first start: to
# change a cluster-wide setting later, use the REST API (docs/DEPLOY.md).
set -euo pipefail
# shellcheck source=common.sh
source /usr/local/lib/pebble/common.sh

require NODE_NAME NODE_ADDRESS VOTERS DB_PASSWORD
# The password goes into YAML and into connection URLs.
[[ $DB_PASSWORD =~ ^[A-Za-z0-9]+$ ]] || die "DB_PASSWORD must be letters and digits only: openssl rand -hex 32"

# A machine that does not vote sleeps sometimes: it never leads and is never the synchronous
# copy, so its sleep cannot hold up a write.
if votes; then sleeps=false; else sleeps=true; fi

umask 077
cat > /tmp/patroni.yml << EOF
scope: pebble
name: $NODE_NAME

restapi:
  listen: 0.0.0.0:8008
  connect_address: $NODE_ADDRESS:8008
  # Reading needs no password; switching the leader or changing settings does.
  authentication:
    username: pebble
    password: $DB_PASSWORD

etcd3:
  hosts: $(voter_addresses | sed 's/$/:2379/' | paste -sd,)

bootstrap:
  # Settings of the whole cluster, stored in etcd when it is created.
  dcs:
    # A commit returns only once a second always-on machine has it on disk, so a switch of
    # leader loses no acknowledged write. When that machine is away, the leader carries on alone.
    synchronous_mode: true
    postgresql:
      use_pg_rewind: true
      use_slots: true
      parameters:
        # An API instance opens up to about 20 connections: its pool, pg-boss's pool and LISTEN.
        max_connections: 200
        # WAL kept for a replica that was away: what lets a machine that slept catch up by
        # streaming. A replica that needs more than this copies the leader's data afresh.
        wal_keep_size: 1GB
        # The most WAL a replication slot may hold back, so a replica that stops reading cannot
        # fill the leader's disk.
        max_slot_wal_keep_size: 4GB
        # How long the leader waits on a replica that has stopped answering, as one whose
        # machine dropped off the network does, before it lets go of it. Until then a commit
        # may wait for that replica's confirmation.
        wal_sender_timeout: 15s
  initdb:
    # Page checksums turn silent disk corruption into an error, and let pg_rewind work.
    - data-checksums
    - encoding: UTF8
    - locale: en_US.utf8
  post_bootstrap: /usr/local/bin/create-database

postgresql:
  listen: 0.0.0.0:5432
  connect_address: $NODE_ADDRESS:5432
  data_dir: /var/lib/postgresql/data/17
  pgpass: /tmp/pgpass
  authentication:
    # The API connects as this superuser too, as it does in development, so a migration that
    # works there works here (it creates the PostGIS extension).
    superuser:
      username: pebble
      password: $DB_PASSWORD
    replication:
      username: replicator
      password: $DB_PASSWORD
  parameters:
    shared_buffers: ${DB_SHARED_BUFFERS:-512MB}
  pg_hba:
    - local all all trust
    - host replication replicator all scram-sha-256
    - host all all all scram-sha-256
  # A machine that joins, or copies the leader's data afresh, asks for a checkpoint at once
  # instead of waiting minutes for an unhurried one on a quiet leader.
  basebackup:
    - checkpoint: fast
  # A former leader that cannot be rewound onto the new leader's history copies its data afresh.
  remove_data_directory_on_rewind_failure: true
  remove_data_directory_on_diverged_timelines: true

tags:
  nofailover: $sleeps
  nosync: $sleeps
EOF

exec patroni /tmp/patroni.yml
