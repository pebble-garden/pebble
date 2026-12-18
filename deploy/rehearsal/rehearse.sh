#!/usr/bin/env bash
# Rehearses the production stacks on one computer with Docker or Podman. It builds the images
# from this checkout, simulates a small cluster (two always-on servers `srv1` and `srv2`, a
# desktop `pc1` that sleeps, and `vps`, which only votes), runs every drill below against it,
# and stops loudly at the first outcome that is not the expected one. At the end, or on failure,
# it removes every container, network, volume and image it made.
#
#   deploy/rehearsal/rehearse.sh
#
#   REHEARSAL_PROJECT  prefix of everything it makes (default pebble-rehearsal)
#   REHEARSAL_SUBNET   the simulated cluster network, three octets (default 10.213.42)
#   REHEARSAL_KEEP     set to 1 to leave everything in place when it stops, for a look around
#
# Each simulated machine is the real node stack (deploy/node/compose.yaml, as a release writes
# it) in a directory of its own, with machine.yaml merged in to wire it to the simulated
# network. Releases are made with deploy/release.sh from a throwaway clone of this checkout, and
# the keepers roll them out exactly as on the real machines. Freezing all of a machine's
# containers is its sleep; killing them is its death. It publishes no host port.
#
# Needs bash, git, openssl and Docker or Podman with Compose 2.24 or newer. Once the images are
# built it takes about nine minutes and 1.1 GB of memory.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
here=$root/deploy/rehearsal
prefix=${REHEARSAL_PROJECT:-pebble-rehearsal}
subnet=${REHEARSAL_SUBNET:-10.213.42}
repo=localhost/$prefix
network=$prefix-cluster
work=$(mktemp -d "${TMPDIR:-/tmp}/$prefix.XXXXXX")
started=$EPOCHREALTIME

declare -A ADDRESS=([srv1]=$subnet.11 [srv2]=$subnet.12 [pc1]=$subnet.21 [vps]=$subnet.31)
readonly OFFSITE=$subnet.40
readonly VOTERS="srv1=http://${ADDRESS[srv1]}:2380,srv2=http://${ADDRESS[srv2]}:2380,vps=http://${ADDRESS[vps]}:2380"
readonly DB_PASSWORD=rehearsal0db0password
results=()

# --- Output ------------------------------------------------------------------------------------

# Seconds since $1, an $EPOCHREALTIME, to a tenth.
since() {
  awk -v from="$1" -v now="$EPOCHREALTIME" 'BEGIN { printf "%.1f", now - from }'
}

say() {
  printf '%s  %6ss  %s\n' "$(date +%T)" "$(since "$started")" "$*"
}

result() {
  results+=("$*")
  say "ok: $*"
}

fail() {
  echo >&2
  echo "REHEARSAL FAILED: $*" >&2
  local m
  for m in srv1 srv2 pc1; do
    [[ -f $work/$m/compose.yaml ]] || continue
    echo "--- $m: keeper, db, api (last lines)" >&2
    docker logs --tail 15 "$(ctr "$m" keeper)" 2>&1 | sed 's/^/  /' >&2 || true
    docker logs --tail 15 "$(ctr "$m" db)" 2>&1 | sed 's/^/  /' >&2 || true
    docker logs --tail 15 "$(ctr "$m" api)" 2>&1 | sed 's/^/  /' >&2 || true
  done
  exit 1
}

# Runs a command until it succeeds, for at most $1 seconds, and prints how long that took.
wait_for() {
  local limit=$1 what=$2 from=$EPOCHREALTIME
  shift 2
  until "$@" > /dev/null 2>&1; do
    awk -v s="$(since "$from")" -v l="$limit" 'BEGIN { exit !(s >= l) }' && fail "$what: not within ${limit}s"
    sleep 1
  done
  since "$from"
}

# Fails unless a command fails for $1 seconds on end.
keeps_failing() {
  local seconds=$1 what=$2
  shift 2
  for ((i = 0; i < seconds; i++)); do
    if "$@" > /dev/null 2>&1; then fail "$what"; fi
    sleep 1
  done
}

# --- The simulated machines --------------------------------------------------------------------

ctr() {
  echo "$prefix-$1-$2-1"
}

x() {
  local machine=$1 service=$2
  shift 2
  docker exec "$(ctr "$machine" "$service")" "$@"
}

machine_compose() {
  local machine=$1
  shift
  (cd "$work/$machine" && docker compose "$@")
}

machine_containers() {
  docker ps -aq --filter "label=com.docker.compose.project=$prefix-$1"
}

freeze() {
  # shellcheck disable=SC2046  # one argument per container
  docker pause $(machine_containers "$1") > /dev/null
}

wake() {
  # shellcheck disable=SC2046
  docker unpause $(machine_containers "$1") > /dev/null
}

kill_machine() {
  # shellcheck disable=SC2046
  docker kill $(docker ps -q --filter "label=com.docker.compose.project=$prefix-$1") > /dev/null
}

# A machine that boots: the engine starts its containers again.
boot() {
  machine_compose "$1" start > /dev/null 2>&1
}

node_env() {
  local machine=$1 profiles=$2
  cat << EOF
COMPOSE_PROJECT_NAME=$prefix-$machine
PEBBLE_DIR=$work/$machine
DOCKER_SOCKET=$socket
NODE_NAME=$machine
NODE_ADDRESS=${ADDRESS[$machine]}
COMPOSE_PROFILES=$profiles
VOTERS=$VOTERS
DB_PASSWORD=$DB_PASSWORD
DB_SHARED_BUFFERS=32MB
BACKUP_S3_ENDPOINT=https://$OFFSITE:8443
BACKUP_S3_REGION=us-east-1
BACKUP_S3_BUCKET=backups
BACKUP_S3_ACCESS_KEY_ID=rehearsal
BACKUP_S3_SECRET_ACCESS_KEY=rehearsal-secret
BACKUP_RETENTION_DAYS=30
APP_URL=http://web:8081
CORS_ORIGINS=
TRUST_PROXY_HOPS=1
AUTH_SECRET=rehearsal-only-secret-0123456789-0123456789
SMTP_URL=smtp://mail:1025
MAIL_FROM=Pebble <no-reply@rehearsal.test>
# --- Placeholder S3_* settings: the API of this checkout still demands them --------------
S3_ENDPOINT=http://s3.invalid
S3_REGION=garage
S3_BUCKET=pebble
S3_ACCESS_KEY_ID=rehearsal
S3_SECRET_ACCESS_KEY=rehearsal
# --- End of the placeholder S3_* settings ---------------------------------------------------
REHEARSAL_MACHINE_IMAGE=$repo/machine
REHEARSAL_NETWORK=$network
REHEARSAL_CERT=$work/certs/offsite.pem
EOF
}

# A homelab machine set up as docs/DEPLOY.md describes, running release $3.
set_up_machine() {
  local machine=$1 profiles=$2 sha=$3
  mkdir -p "$work/$machine"
  node_env "$machine" "$profiles" > "$work/$machine/.env"
  cp "$here/machine.yaml" "$work/$machine/compose.override.yaml"
  compose_of "$sha" > "$work/$machine/compose.yaml"
  machine_compose "$machine" up -d --quiet-pull > /dev/null 2>&1 || fail "$machine did not start"
}

set_up_voter() {
  mkdir -p "$work/vps"
  cp "$root/deploy/voter/compose.yaml" "$work/vps/compose.yaml"
  cp "$here/voter.yaml" "$work/vps/compose.override.yaml"
  printf 'COMPOSE_PROJECT_NAME=%s\nNODE_NAME=vps\nNODE_ADDRESS=%s\nVOTERS=%s\nREHEARSAL_MACHINE_IMAGE=%s\nREHEARSAL_NETWORK=%s\n' \
    "$prefix-vps" "${ADDRESS[vps]}" "$VOTERS" "$repo/machine" "$network" > "$work/vps/.env"
  machine_compose vps up -d > /dev/null 2>&1 || fail "vps did not start"
}

# --- The cluster, seen from machine $1 ---------------------------------------------------------

# Asks machine $1's Patroni for $2 and prints what the jq filter $3 makes of the answer.
patroni() {
  # shellcheck disable=SC2016  # expanded by the bash inside the container
  x "$1" keeper bash -c 'curl -sf --max-time 3 "$1" | jq -c -r "$2"' _ "http://${ADDRESS[$1]}:8008$2" "$3"
}

leader() {
  patroni "$1" /cluster '.members[] | select(.role == "leader") | .name'
}

leader_is() {
  [[ $(leader "$1") == "$2" ]]
}

has_leader() {
  [[ -n $(leader "$1") ]]
}

streaming() {
  [[ $(patroni "$1" /patroni '.replication_state // ""') == streaming ]]
}

switches() {
  patroni "$1" /history length
}

# Changes a setting of the whole cluster through machine $1's Patroni, as docs/DEPLOY.md does.
patch_config() {
  x "$1" keeper curl -sf -u "pebble:$DB_PASSWORD" -X PATCH -H 'Content-Type: application/json' \
    -d "$2" "http://${ADDRESS[$1]}:8008/config" > /dev/null
}

# Postgres here does not wait for the disk. A killed container leaves what it wrote in the host's
# page cache, so no drill depends on it, and a host disk busy with other work slows nothing.
without_fsync() {
  patch_config srv1 '{"postgresql": {"parameters": {"fsync": "off"}}}'
}

# A query on the leader, through machine $1's router. It gives up after a minute.
sql() {
  docker exec -e PGCONNECT_TIMEOUT=3 -e 'PGOPTIONS=-c statement_timeout=60s' "$(ctr "$1" backup)" psql -XAtq -c "$2"
}

# Whether a write through machine $1 succeeds within three seconds.
writes() {
  docker exec -e PGCONNECT_TIMEOUT=3 -e 'PGOPTIONS=-c statement_timeout=3s' "$(ctr "$1" backup)" \
    psql -XAtq -c 'insert into rehearsal_writes default values'
}

# A query on machine $1's own copy of the database.
local_sql() {
  x "$1" db psql -XAtq -U pebble -d pebble -c "$2"
}

app() {
  local machine=$1
  shift
  docker exec -i -e MAIL_API=http://mail:8025 "$(ctr "$machine" api)" node --input-type=module - "$@" < "$here/app.mjs"
}

ready() {
  app "$1" ready
}

api_started_at() {
  docker inspect -f '{{.State.StartedAt}} {{.RestartCount}}' "$(ctr "$1" api)"
}

# Signs up a new user through machine $1, and leaves the address in $email and the id in $id.
# Called directly, never in $(…), so the count goes on.
user_count=0
sign_up() {
  user_count=$((user_count + 1))
  email=user$user_count@rehearsal.test
  id=$(app "$1" signup "$email") || fail "signing up through $1 failed"
}

# A sign-in, a write and a read through machine $1, by a user who exists.
use_app() {
  local machine=$1 email=$2 target=$3 token
  token=$(app "$machine" signin "$email") || fail "signing in through $machine failed"
  app "$machine" block "$token" "$target" || fail "a write through $machine failed"
  app "$machine" blocks "$token" | grep -qx "$target" || fail "a read through $machine did not return the write"
}

# A live update: user A listens through machine $1 while a new user blocks A through $2.
live_update() {
  local listen=$1 act=$2 token listener output=$work/listen-$RANDOM
  token=$(app "$listen" signin user1@rehearsal.test)
  app "$listen" listen "$token" 20 > "$output" 2>&1 &
  listener=$!
  for _ in {1..20}; do
    grep -q ready "$output" && break
    sleep 0.5
  done
  sign_up "$act"
  app "$act" block "$(app "$act" signin "$email")" "$user_a"
  wait "$listener" && grep -q changed "$output"
}

# --- Writes and probes from outside the machines ------------------------------------------------

# Inserts rows as fast as it can, through machine $1's router, and records each acknowledged one.
start_writer() {
  writer_log=$work/writes-$RANDOM
  writer_via=$1
  docker exec "$prefix-offsite" rm -f /tmp/stop-writer
  docker exec -e "PGPASSWORD=$DB_PASSWORD" -e PGCONNECT_TIMEOUT=2 "$prefix-offsite" bash -c "
    while [ ! -e /tmp/stop-writer ]; do
      psql -XAtq -F ' ' -h $(ctr "$1" link) -U pebble -d pebble \
        -c 'insert into rehearsal_writes default values returning id, extract(epoch from clock_timestamp())' 2> /dev/null
      sleep 0.05
    done" > "$writer_log" &
  writer_pid=$!
}

# Stops the writer and fails unless every acknowledged write is in the database.
stop_writer() {
  local ids acked present
  docker exec "$prefix-offsite" touch /tmp/stop-writer
  wait "$writer_pid" || true
  acked=$(wc -l < "$writer_log")
  ((acked > 0)) || fail "no write was acknowledged"
  ids=$(cut -d ' ' -f 1 "$writer_log" | paste -sd,)
  present=$(sql "$writer_via" "select count(*) from rehearsal_writes where id in ($ids)")
  ((present == acked)) || fail "$((acked - present)) of $acked acknowledged writes are missing"
}

# The longest time between two acknowledged writes, in seconds.
longest_gap() {
  awk 'NR > 1 && $2 - last > gap { gap = $2 - last } { last = $2 } END { printf "%.1f", gap }' "$writer_log"
}

# Asks /api/ready of srv1's and srv2's nginx twice a second, as Pangolin's health checks do, each
# from inside its own machine, and logs the second and the answer.
start_prober() {
  probe_log=$work/probe-$RANDOM
  prober_pids=()
  local machine
  for machine in srv1 srv2; do
    x "$machine" link rm -f /tmp/stop-prober
    x "$machine" link bash -c "
      while [ ! -e /tmp/stop-prober ]; do
        echo \$(date +%s) \$(curl -s -o /dev/null -m 2 -w '%{http_code}' http://web:8081/api/ready)
        sleep 0.5
      done" >> "$probe_log" &
    prober_pids+=($!)
  done
}

# Stops the prober, and leaves in $down for how many whole seconds neither server answered ready.
stop_prober() {
  x srv1 link touch /tmp/stop-prober
  x srv2 link touch /tmp/stop-prober
  wait "${prober_pids[@]}" || true
  down=$(sort -n "$probe_log" | awk '
    NR == 1 { first = $1 }
    $2 == 200 { ready[$1] = 1 }
    { last = $1 }
    END { for (t = first; t <= last; t++) if (!(t in ready)) down++; print down + 0 }')
}

# --- Releases ------------------------------------------------------------------------------------

# Commits the clone as it is and prints the commit, the release's name.
commit() {
  git -C "$work/src" -c user.name=rehearsal -c user.email=rehearsal@rehearsal.test commit -q --allow-empty -m "$1"
  git -C "$work/src" rev-parse HEAD
}

# Gives release $1 its images, as CI does when it publishes them: the app's built ones, or a
# broken API image with $2 = broken.
publish() {
  local sha=$1 api=$repo/build-api
  [[ ${2:-} != broken ]] || api=$repo/broken-api
  docker tag "$api" "$repo/pebble-api:$sha"
  docker tag "$repo/build-web" "$repo/pebble-web:$sha"
  docker tag "$repo/build-node" "$repo/pebble-node:$(git -C "$work/src" rev-parse HEAD:deploy/node/image)"
}

compose_of() {
  (cd "$work/src" && IMAGE_REPOSITORY=$repo deploy/release.sh --print "$1")
}

# What deploy/release.sh does over SSH, done through machine $2.
release() {
  compose_of "$1" | docker exec -i "$(ctr "$2" keeper)" keeper release "$1" > /dev/null
}

rolled_out() {
  x "$2" keeper keeper rolled-out "$1"
}

current_release() {
  [[ $(x "$2" keeper keeper status | sed -n 's/^current release: //p') == "$1" ]]
}

runs() {
  [[ $(head -n 1 "$work/$1/compose.yaml") == "# release $2" ]]
}

# --- Setting up ----------------------------------------------------------------------------------

cleanup() {
  local status=$?
  jobs -p | xargs -r kill 2> /dev/null || true
  if [[ -n ${REHEARSAL_KEEP:-} ]]; then
    echo "Left in place: $work and the $prefix-* containers. Run without REHEARSAL_KEEP to clean up."
    return
  fi
  say "removing everything the rehearsal made"
  local machine
  for machine in srv1 srv2 pc1 vps; do
    [[ ! -f $work/$machine/compose.yaml ]] && continue
    # A frozen machine's containers cannot be removed.
    docker ps -q --filter "label=com.docker.compose.project=$prefix-$machine" --filter status=paused |
      xargs -r docker unpause > /dev/null 2>&1 || true
    machine_compose "$machine" down --volumes --remove-orphans --timeout 5 > /dev/null 2>&1 || true
  done
  docker rm -f "$prefix-offsite" > /dev/null 2>&1 || true
  docker network rm "$network" > /dev/null 2>&1 || true
  docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$repo/" | xargs -r docker rmi -f > /dev/null 2>&1 || true
  rm -rf "$work"
  return "$status"
}
trap cleanup EXIT

if [[ -n ${DOCKER_HOST:-} ]]; then
  socket=${DOCKER_HOST#unix://}
elif [[ -S /run/user/$UID/podman/podman.sock ]]; then
  socket=/run/user/$UID/podman/podman.sock
else
  socket=/var/run/docker.sock
fi
[[ -S $socket ]] || fail "no Docker or Podman socket at $socket"

say "building the images from $root"
docker build -q -f "$root/backend/Dockerfile" -t "$repo/build-api" "$root" > /dev/null
docker build -q -f "$root/frontend/Dockerfile" -t "$repo/build-web" "$root" > /dev/null
docker build -q -t "$repo/build-node" "$root/deploy/node/image" > /dev/null
docker tag "$repo/build-node" "$repo/machine"
printf 'FROM %s\nCMD ["node", "-e", "process.exit(1)"]\n' "$repo/build-api" | docker build -q -t "$repo/broken-api" - > /dev/null

# A clone that holds this checkout's deploy/ as it is, committed: release.sh takes a commit.
git clone -q --shared "$root" "$work/src"
rm -rf "$work/src/deploy"
cp -a "$root/deploy" "$work/src/deploy"
git -C "$work/src" add -A deploy

mkdir "$work/certs"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=offsite \
  -addext "subjectAltName=IP:$OFFSITE" -keyout "$work/certs/offsite.key" -out "$work/certs/offsite.pem" 2> /dev/null
chmod 644 "$work/certs/offsite.key"

docker network create --subnet "$subnet.0/24" "$network" > /dev/null
# The offsite bucket, and a place outside the machines to write from.
docker run -d -q --name "$prefix-offsite" --network "$network" --ip "$OFFSITE" --user root \
  -v "$work/certs:/certs:ro" "$repo/build-node" bash -c \
  'mkdir -p /data/backups && exec rclone serve s3 --addr :8443 --cert /certs/offsite.pem --key /certs/offsite.key --auth-key rehearsal,rehearsal-secret /data' > /dev/null

# --- The drills ----------------------------------------------------------------------------------

say "drill: a cluster comes up from nothing, and machines join"
r1=$(commit "release 1")
publish "$r1"
from=$EPOCHREALTIME
set_up_voter
set_up_machine srv1 voter "$r1"
set_up_machine srv2 voter "$r1"
wait_for 180 "a leader" has_leader srv1 > /dev/null
without_fsync
release "$r1" srv1
wait_for 180 "the API through srv1" ready srv1 > /dev/null
wait_for 180 "the API through srv2" ready srv2 > /dev/null
result "two servers and the voter from nothing to the app answering: $(since "$from")s"
from=$EPOCHREALTIME
set_up_machine pc1 "" "$r1"
wait_for 180 "pc1 streaming" streaming pc1 > /dev/null
wait_for 120 "the API through pc1" ready pc1 > /dev/null
result "pc1 joins and serves: $(since "$from")s"
[[ $(patroni pc1 /patroni .tags) == '{"nofailover":true,"nosync":true}' ]] ||
  fail "pc1 is not barred from leading and from being the synchronous copy"
applied=0
for machine in srv1 srv2 pc1; do
  applied=$((applied + $(docker logs "$(ctr "$machine" api)" 2>&1 | grep -c '\[migrate\] applied' || true)))
done
migrations=$(find "$root/backend/migrations" -name '*.sql' | wc -l)
((applied == migrations)) || fail "migrations were applied $applied times in all, for $migrations files"
[[ $(sql srv1 'select count(*) from schema_migrations') == "$migrations" ]] || fail "schema_migrations is incomplete"
result "the $migrations migrations ran once, across the three APIs"
sql srv1 'create table rehearsal_writes (id bigint generated always as identity primary key)' > /dev/null

say "drill: the app works through each machine"
sign_up srv1
user_a=$id
for machine in srv1 srv2 pc1; do
  sign_up "$machine"
  use_app "$machine" "$email" "$user_a"
done
live_update srv2 pc1 || fail "a live update did not arrive"
result "sign-up, sign-in, a write, a read and a live update through every machine"

first=$(leader srv1)
other=srv2
[[ $first == srv1 ]] || other=srv1
say "drill: the leader's machine ($first) is killed while $other writes"
pc1_api=$(api_started_at pc1)
other_api=$(api_started_at "$other")
switches_before=$(switches "$other")
start_writer "$other"
sleep 3
# Each API then holds an idle pooled connection to the leader that is about to go.
ready "$other"
ready pc1
from=$EPOCHREALTIME
kill_machine "$first"
new_leader=$(wait_for 90 "a new leader" leader_is "$other" "$other")
ready_other=$(wait_for 90 "the API through $other" ready "$other")
ready_pc1=$(wait_for 90 "the API through pc1" ready pc1)
sleep 3
stop_writer
gap=$(longest_gap)
[[ $(api_started_at pc1) == "$pc1_api" && $(api_started_at "$other") == "$other_api" ]] ||
  fail "an API restarted to recover"
use_app "$other" user2@rehearsal.test "$user_a"
use_app pc1 user4@rehearsal.test "$user_a"
live=$(wait_for 60 "a live update after the switch" live_update "$other" pc1)
[[ $(leader "$other") != pc1 ]] || fail "pc1 leads"
result "$other leads $new_leader s after the kill; writes resumed after a gap of ${gap}s; no acknowledged write lost"
lost=$(docker logs "$(ctr "$other" api)" 2>&1 | grep -c 'pooled connection was lost' || true)
lost=$((lost + $(docker logs "$(ctr pc1 api)" 2>&1 | grep -c 'pooled connection was lost' || true)))
result "APIs ready again without a restart, after losing $lost idle pooled connections between them: $other after ${ready_other}s, pc1 after ${ready_pc1}s; live updates through $other after another ${live}s"

say "drill: the old leader ($first) comes back"
from=$EPOCHREALTIME
boot "$first"
wait_for 120 "$first streaming again" streaming "$first" > /dev/null
leader_is "$other" "$other" || fail "$first took the leader's role back"
wait_for 120 "the API through $first" ready "$first" > /dev/null
[[ $(switches "$other") == $((switches_before + 1)) ]] || fail "more than one switch of leader"
result "$first is a replica again and serves after $(since "$from")s"

say "drill: the synchronous copy's machine ($first) drops off the network while $other writes"
start_writer "$other"
sleep 2
# Frozen, it answers nothing and closes nothing, as a machine whose network is gone.
freeze "$first"
frozen_at=$(date +%s)
sleep 45
stop_writer
gap=$(longest_gap)
(($(tail -n 1 "$writer_log" | cut -d ' ' -f 2 | cut -d . -f 1) > frozen_at + 30)) ||
  fail "writes did not go on without the synchronous copy"
awk -v g="$gap" 'BEGIN { exit !(g < 40) }' || fail "writes paused for ${gap}s without the synchronous copy"
wake "$first"
wait_for 60 "$first streaming again" streaming "$first" > /dev/null
leader_is "$other" "$other" || fail "the leader changed when its synchronous copy dropped off"
result "the synchronous copy gone: writes paused for ${gap}s and went on alone; no acknowledged write lost; it streams again on its return"

say "drill: pc1 sleeps for 45 s while writes continue"
start_writer "$other"
sleep 2
freeze pc1
sleep 45
target=$(sql "$other" 'select pg_current_wal_lsn()')
gap=$(longest_gap)
from=$EPOCHREALTIME
wake pc1
caught_up=$(wait_for 60 "pc1 catching up" bash -c "[[ \$(docker exec $(ctr pc1 db) psql -XAtq -U pebble -d pebble -c \"select pg_last_wal_replay_lsn() >= '$target'\") == t ]]")
ready_pc1=$(wait_for 60 "the API through pc1" ready pc1)
stop_writer
awk -v g="$gap" 'BEGIN { exit !(g < 3) }' || fail "writes stalled for ${gap}s while pc1 slept"
use_app pc1 user4@rehearsal.test "$user_a"
result "pc1's sleep held writes up for at most ${gap}s; awake, it caught up in ${caught_up}s and its API was ready after ${ready_pc1}s"

say "drill: pc1 is away for longer than the leader keeps WAL for it"
leader_now=$(leader "$other")
patch_config "$other" '{"member_slots_ttl": "0", "postgresql": {"parameters": {"wal_keep_size": "0", "max_slot_wal_keep_size": "32MB"}}}'
freeze pc1
wait_for 150 "pc1's replication slot to go" bash -c "[[ \$(docker exec $(ctr "$leader_now" db) psql -XAtq -U pebble -d pebble -c \"select count(*) from pg_replication_slots where slot_name = 'pc1' and wal_status <> 'lost'\") == 0 ]]" > /dev/null
sql "$other" 'create table rehearsal_bulk as select repeat(md5(i::text), 30) as filler from generate_series(1, 40000) i' > /dev/null
for _ in 1 2 3; do
  sql "$other" 'insert into rehearsal_bulk select filler from rehearsal_bulk limit 20000' > /dev/null
  sql "$other" 'select pg_switch_wal()' > /dev/null
  sql "$other" 'checkpoint' > /dev/null
done
sql "$other" 'drop table rehearsal_bulk' > /dev/null
rows=$(sql "$other" 'select count(*) from rehearsal_writes')
from=$EPOCHREALTIME
wake pc1
rebuilt_and_streaming() {
  docker logs "$(ctr pc1 keeper)" 2>&1 | grep -q 'copies the leader' && streaming pc1
}
rebuilt=$(wait_for 180 "pc1 rebuilt and streaming" rebuilt_and_streaming)
[[ $(local_sql pc1 'select count(*) from rehearsal_writes') == "$rows" ]] || fail "pc1's rebuilt copy differs from the leader's"
wait_for 60 "the API through pc1" ready pc1 > /dev/null
patch_config "$other" '{"member_slots_ttl": "30min", "postgresql": {"parameters": {"wal_keep_size": "1GB", "max_slot_wal_keep_size": "4GB"}}}'
result "pc1, away past the WAL kept for it, copied the leader's data afresh by itself and streams again after ${rebuilt}s"

say "drill: one voter (vps) is down"
start_writer "$other"
machine_compose vps stop etcd > /dev/null 2>&1
sleep 20
machine_compose vps start etcd > /dev/null 2>&1
stop_writer
gap=$(longest_gap)
awk -v g="$gap" 'BEGIN { exit !(g < 3) }' || fail "writes stalled for ${gap}s with one voter down"
leader_is "$other" "$other" || fail "the leader changed with one voter down"
result "one voter down: nothing happened (longest gap between writes ${gap}s)"

say "drill: the vps is cut off from the homelab"
start_writer "$other"
docker network disconnect "$network" "$(ctr vps machine)"
sleep 20
docker network connect --ip "${ADDRESS[vps]}" "$network" "$(ctr vps machine)"
stop_writer
gap=$(longest_gap)
awk -v g="$gap" 'BEGIN { exit !(g < 3) }' || fail "writes stalled for ${gap}s with the vps cut off"
back=$(wait_for 60 "the vps's etcd member healthy again" x vps etcd etcdctl endpoint health --cluster)
result "the vps cut off: writes went on (longest gap ${gap}s); back in the cluster ${back}s after it was reachable again"

say "drill: two voters ($first and vps) are down"
start_writer "$other"
sleep 2
from=$EPOCHREALTIME
machine_compose "$first" stop etcd > /dev/null 2>&1
machine_compose vps stop etcd > /dev/null 2>&1
no_writes() {
  ! writes "$other"
}
stopped=$(wait_for 60 "writes to stop" no_writes)
keeps_failing 10 "the API was ready with no quorum" ready "$other"
from=$EPOCHREALTIME
machine_compose vps start etcd > /dev/null 2>&1
resumed=$(wait_for 120 "writes after the vps's etcd is back" writes "$other")
machine_compose "$first" start etcd > /dev/null 2>&1
wait_for 60 "the API through $other" ready "$other" > /dev/null
stop_writer
result "two voters down: writes stopped after ${stopped}s and resumed ${resumed}s after one voter came back, by themselves"

say "drill: a release rolls out while pc1 sleeps, and pc1 catches up when it wakes"
r2=$(commit "release 2")
publish "$r2"
freeze pc1
sleep 5
start_prober
from=$EPOCHREALTIME
release "$r2" "$other"
rolled=$(wait_for 360 "release 2 on every machine that is awake" rolled_out "$r2" "$other")
stop_prober
[[ $down == 0 ]] || fail "neither server was ready for ${down}s during the release"
if ! runs srv1 "$r2" || ! runs srv2 "$r2" || ! runs pc1 "$r1"; then fail "the release did not reach exactly srv1 and srv2"; fi
# The keepers' logs show the updates one after the other.
overlap=$(for machine in srv1 srv2; do docker logs -t "$(ctr "$machine" keeper)" 2>&1 | grep -E "updating from|runs $r2, and" | sed "s/^/$machine /"; done |
  sort -k 2 | awk '/updating/ { open++ } /runs/ { open-- } open > 1 { bad = 1 } END { print bad + 0 }')
[[ $overlap == 0 ]] || fail "two machines updated at the same time"
result "release 2 rolled over srv1 and srv2 one at a time in ${rolled}s, with a server ready throughout"
from=$EPOCHREALTIME
wake pc1
stopped=$(wait_for 30 "pc1 to stop serving its old release" bash -c "[[ -z \$(docker ps -q --filter name=$(ctr pc1 web) --filter status=running) ]]")
caught=$(wait_for 240 "pc1 on release 2" bash -c "head -n 1 $work/pc1/compose.yaml | grep -q $r2 && docker exec -i -e MAIL_API=x $(ctr pc1 api) node --input-type=module - ready < $here/app.mjs")
result "pc1 woke on release 1, stopped serving after ${stopped}s, and served release 2 ${caught}s after waking"

say "drill: a release that cannot become ready is taken back"
r3=$(commit "release 3, broken")
publish "$r3" broken
start_prober
release "$r3" "$other"
back=$(wait_for 600 "release 3 to be taken back" current_release "$r2" "$other")
sleep 5
stop_prober
[[ $down == 0 ]] || fail "neither server was ready for ${down}s during the broken release"
for machine in srv1 srv2 pc1; do
  runs "$machine" "$r2" || fail "$machine does not run release 2 again"
  wait_for 60 "the API through $machine" ready "$machine" > /dev/null
done
result "release 3 failed on one machine, which went back to release 2; taken back after ${back}s, with a server ready throughout"

say "drill: the database image is updated by rolling, with one switch"
echo "# rehearsal: a new database image" >> "$work/src/deploy/node/image/Dockerfile"
git -C "$work/src" add deploy/node/image/Dockerfile
r4=$(commit "release 4, database image")
publish "$r4"
switches_before=$(switches "$other")
leader_before=$(leader "$other")
start_writer "$other"
start_prober
release "$r4" "$other"
rolled=$(wait_for 600 "release 4 on every machine" rolled_out "$r4" "$other")
stop_prober
stop_writer
gap=$(longest_gap)
[[ $(switches "$other") == $((switches_before + 1)) ]] || fail "the database update did not switch leaders exactly once"
[[ $(leader "$other") != "$leader_before" ]] || fail "the leader did not hand its role on"
for machine in srv1 srv2 pc1; do
  [[ $(docker inspect -f '{{.Config.Image}}' "$(ctr "$machine" db)") == "$repo/pebble-node:$(git -C "$work/src" rev-parse HEAD:deploy/node/image)" ]] ||
    fail "$machine's database runs the old image"
  wait_for 60 "$machine's keeper on the new image" bash -c "[[ \$(docker inspect -f '{{.Config.Image}}' $(ctr "$machine" keeper)) == $repo/pebble-node:$(git -C "$work/src" rev-parse HEAD:deploy/node/image) ]]" > /dev/null
done
result "the database image rolled over all three in ${rolled}s with one switch; writes paused ${gap}s at most, no server ready for ${down}s, no acknowledged write lost"

say "drill: a backup is taken, and a fresh cluster is restored from it"
backup_leader=$(leader srv1)
x "$backup_leader" backup backup now > /dev/null || fail "the backup failed"
[[ $(x "$backup_leader" backup backup list | wc -l) == 1 ]] || fail "the backup is not offsite"
follower=srv1
[[ $backup_leader != srv1 ]] || follower=srv2
x "$follower" backup backup if-due > /dev/null || fail "another machine does not see today's backup"
rows=$(sql srv1 'select count(*) from rehearsal_writes')
from=$EPOCHREALTIME
for machine in srv1 srv2 pc1 vps; do
  machine_compose "$machine" down --volumes --timeout 5 > /dev/null 2>&1
done
set_up_voter
for machine in srv1 srv2; do
  machine_compose "$machine" up -d > /dev/null 2>&1 || fail "$machine did not start again"
done
wait_for 180 "a leader in the fresh cluster" has_leader srv1 > /dev/null
without_fsync
release "$r4" srv1
wait_for 180 "the fresh cluster's API" ready srv1 > /dev/null
# Each keeper has seen the release, so none starts an API again while the restore runs.
for machine in srv1 srv2; do
  wait_for 60 "$machine's keeper on release 4" bash -c "docker logs $(ctr "$machine" keeper) 2>&1 | grep -q 'the current release'" > /dev/null
done
machine_compose srv1 stop api > /dev/null 2>&1
machine_compose srv2 stop api > /dev/null 2>&1
x srv1 backup backup restore-db > /dev/null || fail "the restore failed"
machine_compose srv1 start api > /dev/null 2>&1
machine_compose srv2 start api > /dev/null 2>&1
wait_for 120 "the restored cluster's API" ready srv2 > /dev/null
[[ $(sql srv2 'select count(*) from rehearsal_writes') == "$rows" ]] || fail "the restored database differs"
token=$(app srv2 signin user2@rehearsal.test) || fail "a user of the backup cannot sign in"
app srv2 blocks "$token" | grep -qx "$user_a" || fail "a user's data is missing after the restore"
result "a fresh cluster restored from the night's backup holds the same data, after $(since "$from")s"

echo
say "every drill passed"
for line in "${results[@]}"; do
  echo "  - $line"
done
