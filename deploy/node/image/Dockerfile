# The image every homelab machine runs next to the app's two: Postgres 17 + PostGIS under
# Patroni, and the small services around it. One image, four commands (see ../compose.yaml):
#
#   db        Postgres, run and replicated by Patroni
#   router    HAProxy: one local address that always leads to the database's leader
#   backup    the nightly offsite dump, and its restore
#   keeper    keeps this machine on the current release and its copy of the database usable
#
# Its tag is the git tree id of this directory, so it changes only when something here changes,
# and a release that does not touch it restarts none of these services.
FROM docker.io/library/postgres:17.12-bookworm

# The image's apt source carries only Postgres 17 itself; Patroni and PostGIS come from the same
# PGDG repository's main component.
RUN sed -i 's/ main 17$/ main/' /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-17-postgis-3 patroni python3-etcd haproxy curl jq \
  && rm -rf /var/lib/apt/lists/*

# Single static binaries, straight from their images.
COPY --from=docker.io/rclone/rclone:1.76.1 /usr/local/bin/rclone /usr/local/bin/rclone
COPY --from=gcr.io/etcd-development/etcd:v3.6.18 /usr/local/bin/etcdctl /usr/local/bin/etcdctl
COPY --from=docker.io/library/docker:29.10.2-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker.io/library/docker:29.10.2-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

COPY common.sh /usr/local/lib/pebble/common.sh
COPY db.sh /usr/local/bin/db
COPY create-database.sh /usr/local/bin/create-database
COPY router.sh /usr/local/bin/router
COPY backup.sh /usr/local/bin/backup
COPY keeper.sh /usr/local/bin/keeper

USER postgres
ENTRYPOINT []
