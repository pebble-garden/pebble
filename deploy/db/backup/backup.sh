#!/usr/bin/env bash
# Offsite backups of the Pebble database and photo bucket, and their restore. Entrypoint of the
# `backup` image in ../compose.yaml:
#
#   backup schedule            the container's command: a backup a day, retried hourly on failure
#   backup now                 back up immediately
#   backup list                the database dumps held offsite
#   backup restore-db [dump]   put a dump, by default the newest, in place of the database
#   backup restore-photos      copy the offsite photos back into the photo bucket
#   backup rclone <args>       rclone with both stores configured, as `offsite:` and `photos:`
#
# The database is the one libpq's PG* variables name. The offsite bucket holds:
#
#   db/pebble-<UTC time>.dump     pg_dump archives, deleted after BACKUP_RETENTION_DAYS
#   photos/                       a mirror of the photo bucket
#   photos-removed/<UTC time>/    photos deleted or replaced since, kept BACKUP_RETENTION_DAYS
#   completed                     written last by each backup that got through every step
set -euo pipefail

# UTC; early morning on the US east coast.
readonly DAILY_AT=09:00
readonly HEALTHY=/tmp/backup-ok

log() {
  echo "$(date -u +%FT%TZ) $*"
}

die() {
  log "error: $*" >&2
  exit 1
}

# rclone reads a remote called <name> from RCLONE_CONFIG_<NAME>_*.
remote() {
  local prefix=RCLONE_CONFIG_$1
  export "${prefix}_TYPE=s3" "${prefix}_PROVIDER=Other" "${prefix}_ENDPOINT=$2" "${prefix}_REGION=$3" \
    "${prefix}_ACCESS_KEY_ID=$4" "${prefix}_SECRET_ACCESS_KEY=$5"
}

configure() {
  local name
  for name in BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID \
    BACKUP_S3_SECRET_ACCESS_KEY S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
    [[ -n ${!name:-} ]] || die "$name is not set"
  done
  [[ $BACKUP_S3_ENDPOINT == https://* ]] ||
    die "BACKUP_S3_ENDPOINT must be an https:// URL: backups cross the internet"
  [[ ${BACKUP_RETENTION_DAYS:-} =~ ^[1-9][0-9]*$ ]] ||
    die "BACKUP_RETENTION_DAYS must be a number of days"

  # No config file: the two remotes are the variables set here.
  export RCLONE_CONFIG=/dev/null
  remote OFFSITE "$BACKUP_S3_ENDPOINT" "$BACKUP_S3_REGION" "$BACKUP_S3_ACCESS_KEY_ID" "$BACKUP_S3_SECRET_ACCESS_KEY"
  remote PHOTOS "$S3_ENDPOINT" "$S3_REGION" "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY"
  # Both keys are limited to their bucket and may not create it.
  export RCLONE_S3_NO_CHECK_BUCKET=true
  # An object's age is counted from its upload, so a photo is kept for the retention period
  # from the day it was moved to photos-removed/, however old the photo itself is.
  export RCLONE_USE_SERVER_MODTIME=true
  offsite=offsite:$BACKUP_S3_BUCKET
  photos=photos:$S3_BUCKET
}

# One statement, run in the server's maintenance database.
sql() {
  psql --dbname=postgres --no-psqlrc --tuples-only --no-align --quiet --set ON_ERROR_STOP=1 --command "$1"
}

# Tables that belong to an extension (PostGIS creates some) do not count.
table_count() {
  psql --no-psqlrc --tuples-only --no-align --command "
    select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and n.nspname !~ '^(pg_|information_schema\$)'
      and not exists (select from pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')"
}

backup_database() {
  local name=pebble-$1.dump file=$work/dump tables
  # A server that was just set up has nothing to keep, and its dump would become the newest
  # one offsite right when the previous one is about to be restored.
  tables=$(table_count)
  ((tables > 0)) || die "database $PGDATABASE on $PGHOST has no tables: nothing to back up"
  pg_dump --format=custom --file="$file"
  # Reads the whole archive back, so a damaged dump fails today and not on the day it is needed.
  pg_restore --file=/dev/null "$file"
  rclone copyto "$file" "$offsite/db/$name"
  log "database: uploaded $name, $(stat -c %s "$file") bytes"
}

backup_photos() {
  local in_bucket in_mirror
  # An empty bucket in front of a mirror that holds photos is a storage cluster that was just
  # rebuilt. Mirroring it would move every offsite photo aside.
  in_bucket=$(rclone lsf "$photos")
  in_mirror=$(rclone lsf "$offsite/photos")
  [[ -n $in_bucket || -z $in_mirror ]] ||
    die "the photo bucket is empty and its offsite mirror is not: run restore-photos first"
  # --checksum compares sizes and MD5s from the two listings. Whatever the sync would delete or
  # overwrite offsite is moved aside instead, so a photo removed by mistake can be brought back.
  rclone sync --checksum "$photos" "$offsite/photos" --backup-dir "$offsite/photos-removed/$1"
  log "photos: mirrored, offsite now holds $(rclone size --json "$offsite/photos")"
}

backup() {
  local stamp
  stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
  # Database first: the mirror then holds every photo the dump refers to.
  backup_database "$stamp"
  backup_photos "$stamp"
  rclone delete --min-age "${BACKUP_RETENTION_DAYS}d" --include '/db/**' --include '/photos-removed/**' "$offsite"
  echo "$stamp" | rclone rcat "$offsite/completed"
  # The image has no curl; this is a plain GET.
  [[ -z ${BACKUP_HEARTBEAT_URL:-} ]] || rclone copyurl "$BACKUP_HEARTBEAT_URL" --stdout > /dev/null ||
    log "the backup is complete, but the heartbeat URL could not be reached"
}

# True while no backup has completed since the latest $DAILY_AT. An offsite bucket that cannot be
# listed counts as due too; the backup that follows then fails where it can be seen.
due() {
  local now slot
  now=$(date -u +%s)
  slot=$(date -u -d "today $DAILY_AT" +%s)
  ((slot <= now)) || slot=$(date -u -d "yesterday $DAILY_AT" +%s)
  [[ -z $(rclone lsf --max-age "$((now - slot))s" --include /completed "$offsite") ]]
}

schedule() {
  trap 'exit 0' TERM INT
  while true; do
    # Each attempt is its own process, so any failing step ends it; errexit would not do that
    # for a function called in a condition.
    if "$0" if-due; then
      touch "$HEALTHY"
    else
      rm -f "$HEALTHY"
      log "today's backup is not complete; trying again in an hour"
    fi
    sleep 3600 &
    wait $!
  done
}

restore_database() {
  local name=$1 file=$work/dump clients aside
  [[ -n $name ]] || name=$(rclone lsf "$offsite/db" | sort | tail -n 1)
  [[ -n $name ]] || die "there are no dumps offsite"
  clients=$(sql "select count(*) from pg_stat_activity where datname = '$PGDATABASE'")
  ((clients == 0)) ||
    die "database $PGDATABASE has $clients open connections: stop the API on every node first"
  rclone copyto "$offsite/db/$name" "$file"
  [[ -s $file ]] || die "there is no dump called $name offsite"

  # The dump goes into a database of its own, made from the empty template0 as pg_dump expects
  # (the one the PostGIS image prepares already holds schemas the dump creates). It takes the
  # place of the current database only once it is complete, and the current one is kept.
  # The drop clears away what a restore that failed half way left behind.
  PGOPTIONS=--client-min-messages=warning sql "drop database if exists ${PGDATABASE}_restoring"
  sql "create database ${PGDATABASE}_restoring template template0"
  pg_restore --dbname="${PGDATABASE}_restoring" --no-owner --single-transaction --exit-on-error "$file"
  aside=${PGDATABASE}_replaced_$(date -u +%Y%m%d_%H%M%S)
  psql --dbname=postgres --no-psqlrc --quiet --set ON_ERROR_STOP=1 --single-transaction \
    --command "alter database $PGDATABASE rename to $aside" \
    --command "alter database ${PGDATABASE}_restoring rename to $PGDATABASE"
  log "database: $name is now $PGDATABASE on $PGHOST; what it replaced is kept as $aside"
}

restore_photos() {
  rclone copy --checksum "$offsite/photos" "$photos"
  log "photos: restored, the bucket now holds $(rclone size --json "$photos")"
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case ${1:-} in
  schedule)
    schedule
    ;;
  if-due)
    configure
    if due; then backup; fi
    ;;
  now)
    configure
    backup
    ;;
  list)
    configure
    rclone lsf --format tsp --separator '  ' "$offsite/db" | sort
    ;;
  restore-db)
    configure
    restore_database "${2:-}"
    ;;
  restore-photos)
    configure
    restore_photos
    ;;
  rclone)
    configure
    shift
    rclone "$@"
    ;;
  *)
    die "usage: backup schedule | now | list | restore-db [dump] | restore-photos | rclone <args>"
    ;;
esac
