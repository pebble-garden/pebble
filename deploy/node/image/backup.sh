#!/usr/bin/env bash
# Offsite backups of the Pebble database, and their restore. Runs on every homelab machine as
# the `backup` service of ../compose.yaml:
#
#   backup schedule            the service's command: a backup a day, retried hourly on failure
#   backup now                 back up immediately, from whichever machine this is
#   backup list                the dumps held offsite
#   backup restore-db [dump]   put a dump, by default the newest, in place of the database
#   backup rclone <args>       rclone with the offsite bucket configured as `offsite:`
#
# The database is the one libpq's PG* variables name: the leader, through this machine's router.
# Every machine checks every hour whether today's backup is offsite, and only the machine whose
# Postgres leads takes it, so there is one backup a night wherever the leader is. The offsite
# bucket holds:
#
#   db/pebble-<UTC time>.dump     pg_dump archives, deleted after BACKUP_RETENTION_DAYS
#   completed                     written last by each backup that got through every step
set -euo pipefail
# shellcheck source=common.sh
source /usr/local/lib/pebble/common.sh

# UTC; early morning on the US east coast.
readonly DAILY_AT=09:00
readonly HEALTHY=/tmp/backup-ok

configure() {
  require BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY
  [[ $BACKUP_S3_ENDPOINT == https://* ]] ||
    die "BACKUP_S3_ENDPOINT must be an https:// URL: backups cross the internet"
  [[ ${BACKUP_RETENTION_DAYS:-} =~ ^[1-9][0-9]*$ ]] ||
    die "BACKUP_RETENTION_DAYS must be a number of days"

  # No config file: rclone reads the remote `offsite` from these variables. The key is limited
  # to its bucket and may not create it.
  export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_OFFSITE_TYPE=s3 RCLONE_CONFIG_OFFSITE_PROVIDER=Other \
    RCLONE_CONFIG_OFFSITE_ENDPOINT=$BACKUP_S3_ENDPOINT RCLONE_CONFIG_OFFSITE_REGION=$BACKUP_S3_REGION \
    RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=$BACKUP_S3_ACCESS_KEY_ID \
    RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=$BACKUP_S3_SECRET_ACCESS_KEY RCLONE_S3_NO_CHECK_BUCKET=true
  offsite=offsite:$BACKUP_S3_BUCKET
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

backup() {
  local name file=$work/dump tables
  name=pebble-$(date -u +%Y-%m-%dT%H%M%SZ).dump
  # A cluster that was just set up has nothing to keep, and its dump would become the newest
  # one offsite right when the previous one is about to be restored.
  tables=$(table_count)
  ((tables > 0)) || die "database $PGDATABASE has no tables: nothing to back up"
  pg_dump --format=custom --file="$file"
  # Reads the whole archive back, so a damaged dump fails today and not on the day it is needed.
  pg_restore --file=/dev/null "$file"
  rclone copyto "$file" "$offsite/db/$name"
  log "uploaded $name, $(stat -c %s "$file") bytes"
  rclone delete --min-age "${BACKUP_RETENTION_DAYS}d" --include '/db/**' "$offsite"
  date -u +%FT%TZ | rclone rcat "$offsite/completed"
  [[ -z ${BACKUP_HEARTBEAT_URL:-} ]] || curl -fsS --max-time 30 -o /dev/null "$BACKUP_HEARTBEAT_URL" ||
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
    fi
    sleep 3600 &
    wait $!
  done
}

# Succeeds while today's backup is offsite. When it is not, the machine that leads takes it and
# every other machine reports it as missing until then.
if_due() {
  due || return 0
  if ! leads; then
    log "today's backup is not offsite yet; the machine that leads takes it"
    return 1
  fi
  backup
}

restore_database() {
  local name=$1 file=$work/dump clients aside
  [[ -n $name ]] || name=$(rclone lsf "$offsite/db" | sort | tail -n 1)
  [[ -n $name ]] || die "there are no dumps offsite"
  clients=$(sql "select count(*) from pg_stat_activity where datname = '$PGDATABASE'")
  ((clients == 0)) ||
    die "database $PGDATABASE has $clients open connections: stop the API on every machine first"
  rclone copyto "$offsite/db/$name" "$file"
  [[ -s $file ]] || die "there is no dump called $name offsite"

  # The dump goes into a database of its own, made from the empty template0 as pg_dump expects.
  # It takes the place of the current database only once it is complete, and the current one is
  # kept. The drop clears away what a restore that failed half way left behind.
  PGOPTIONS=--client-min-messages=warning sql "drop database if exists ${PGDATABASE}_restoring"
  sql "create database ${PGDATABASE}_restoring template template0"
  pg_restore --dbname="${PGDATABASE}_restoring" --no-owner --single-transaction --exit-on-error "$file"
  aside=${PGDATABASE}_replaced_$(date -u +%Y%m%d_%H%M%S)
  psql --dbname=postgres --no-psqlrc --quiet --set ON_ERROR_STOP=1 --single-transaction \
    --command "alter database $PGDATABASE rename to $aside" \
    --command "alter database ${PGDATABASE}_restoring rename to $PGDATABASE"
  log "$name is now database $PGDATABASE; what it replaced is kept as $aside"
}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

case ${1:-} in
  schedule)
    schedule
    ;;
  if-due)
    configure
    if_due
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
  rclone)
    configure
    shift
    rclone "$@"
    ;;
  *)
    die "usage: backup schedule | now | list | restore-db [dump] | rclone <args>"
    ;;
esac
