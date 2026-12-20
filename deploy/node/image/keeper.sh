#!/usr/bin/env bash
# Keeps this machine on the cluster's current release, and its copy of the database usable.
# Runs on every homelab machine as the `keeper` service of ../compose.yaml:
#
#   keeper run                the service's command: a turn every few seconds
#   keeper release <sha>      make <sha> the current release; its Compose file comes on stdin
#   keeper status             the current release, and what each machine runs
#   keeper rolled-out <sha>   exits 0 once every machine that is awake runs <sha>, 1 while one
#                             does not yet, 2 when <sha> is not the current release
#
# The current release lives in etcd, which the machines already vote through:
#
#   /pebble/release           the commit every machine should run
#   /pebble/previous          the one before it, to which a release that never works is taken back
#   /pebble/compose/<sha>     that commit's node Compose file, its images written in
#   /pebble/machines/<name>   when a machine last reported, and the release it runs
#
# A machine that does not run the current release takes the etcd lock `pebble-update`, so
# machines update one at a time. It writes the release's Compose file next to its .env, starts
# it, and waits until nginx answers /api/ready for the API behind it. A release that does not get
# there is taken off this machine again, and if no machine runs it, it is taken back for all of
# them. A machine that was asleep or off and wakes behind stops serving until it has caught up.
set -euo pipefail
# shellcheck source=common.sh
source /usr/local/lib/pebble/common.sh

# How often a turn runs, and how long a machine may stay silent and still count as awake.
readonly TURN_SECONDS=5
readonly AWAKE_SECONDS=60
# A replica that has not streamed from the leader for this long copies the leader's data afresh.
# The rehearsal shortens it.
readonly STUCK_SECONDS=${KEEPER_STUCK_SECONDS:-120}
# After a release failed here while another machine runs it, this machine tries again this much
# later; after an image could not be fetched, a minute later.
readonly RETRY_SECONDS=600
# What one turn leaves for the next: the turns are separate processes.
readonly state=/tmp/keeper

require NODE_NAME NODE_ADDRESS VOTERS DB_PASSWORD
ETCDCTL_ENDPOINTS=$(voter_addresses | sed 's|.*|http://&:2379|' | paste -sd,)
export ETCDCTL_ENDPOINTS

etcd() {
  etcdctl --dial-timeout=3s --command-timeout=10s "$@"
}

value() {
  etcd get --print-value-only "$1"
}

# Logs a line only when it differs from the last one said this way, so a condition that lasts
# is logged once and not every turn.
say() {
  [[ $(cat "$state/said" 2> /dev/null) == "$*" ]] && return
  echo "$*" > "$state/said"
  log "$*"
}

# Compose for a file in this directory other than compose.yaml, with compose.override.yaml
# merged in as Compose merges it into compose.yaml.
compose_for() {
  local files=(-f "$1")
  shift
  [[ ! -f compose.override.yaml ]] || files+=(-f compose.override.yaml)
  docker compose "${files[@]}" "$@"
}

# The release this machine runs: the first line of its Compose file names it.
running() {
  [[ ! -f compose.yaml ]] || sed -n '1s/^# release //p' compose.yaml
}

# One line per machine: its name, the release it runs and the seconds since it last reported.
machines() {
  local now key seen release
  now=$(date +%s)
  etcd get --prefix /pebble/machines/ | while read -r key && read -r seen release; do
    echo "${key#/pebble/machines/} ${release:--} $((now - seen))"
  done
}

report() {
  etcd put "/pebble/machines/$NODE_NAME" "$(date +%s) $(running)" > /dev/null
}

# Whether a machine other than this one that is awake does not run release $1 yet.
others_behind() {
  local name release age
  while read -r name release age; do
    if [[ $name != "$NODE_NAME" && $release != "$1" ]] && ((age <= AWAKE_SECONDS)); then return 0; fi
  done < <(machines)
  return 1
}

# Whether a machine other than this one runs release $1.
runs_elsewhere() {
  local name release age
  while read -r name release age; do
    if [[ $name != "$NODE_NAME" && $release == "$1" ]]; then return 0; fi
  done < <(machines)
  return 1
}

# Whether the next Compose file changes this machine's Postgres.
database_changes() {
  [[ -f compose.yaml ]] || return 0
  [[ $(compose_for compose.yaml config --hash db) != $(compose_for compose.yaml.next config --hash db) ]]
}

# Starts what compose.yaml describes, all but the keeper, and waits until nginx answers
# /api/ready: the path from nginx through the API to the database's leader works.
#
# An API that loses its database connection while it starts, as when the leader moves at that
# moment, exits and is started again by its restart policy. One that keeps exiting does not work.
start() {
  local services restarts
  mapfile -t services < <(docker compose config --services | grep -vx keeper)
  docker compose up -d --remove-orphans "${services[@]}" || return
  for _ in {1..90}; do
    docker compose exec -T web wget -q -O /dev/null http://127.0.0.1:8081/api/ready 2> /dev/null && return
    restarts=$(docker inspect -f '{{.RestartCount}}' "$(docker compose ps -a -q api)") || return 1
    ((restarts < 3)) || return 1
    sleep 2
  done
  return 1
}

# Asks Patroni to hand the leader's role to another machine, so that restarting this machine's
# Postgres costs one switch and no outage. Without a machine that can take it over, Postgres
# restarts here in place.
hand_off_leadership() {
  log "this machine leads: handing the leader's role to another machine first"
  # Only the synchronous copy may take it over. A server that has just updated its own Postgres
  # becomes that copy again a few seconds after it streams.
  for _ in {1..60}; do
    curl -sf --max-time 3 "$(patroni_url)/cluster" |
      jq -e '.members[] | select(.role == "sync_standby" and .state == "streaming")' > /dev/null && break
    sleep 2
  done
  if ! curl -sf --max-time 60 -u "pebble:$DB_PASSWORD" -H 'Content-Type: application/json' \
    -d "{\"leader\": \"$NODE_NAME\"}" "$(patroni_url)/switchover" > /dev/null; then
    log "no other machine can lead right now: the database restarts here in place"
    return
  fi
  for _ in {1..30}; do
    leads || return 0
    sleep 1
  done
}

# Puts /pebble/release back to /pebble/previous, unless someone has released again meanwhile.
take_back() {
  local previous
  previous=$(value /pebble/previous)
  if [[ -z $previous ]]; then
    log "no machine runs $1, and there is no earlier release to take it back to"
    return
  fi
  etcd txn --interactive=false > /dev/null << EOF
value("/pebble/release") = "$1"

put /pebble/release $previous


EOF
  log "no machine runs $1: it is taken back, and every machine stays on or returns to $previous"
}

# The keeper cannot replace its own container: stopping it would end the command that replaces
# it. When a release changes the keeper, a one-off container started from the new image does it.
renew_keeper() {
  local id wanted image
  id=$(docker compose ps -q keeper)
  wanted=$(docker compose config --hash keeper | cut -d ' ' -f 2)
  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id") != "$wanted" ]] || return 0
  image=$(docker compose config --format json | jq -r .services.keeper.image)
  log "the release changes the keeper itself, which is replaced in a moment"
  docker run -d --rm --user root -v "$DOCKER_SOCKET:/var/run/docker.sock" -v "$PEBBLE_DIR:$PEBBLE_DIR" \
    -w "$PEBBLE_DIR" "$image" docker compose up -d --no-deps keeper > /dev/null
}

# Brings this machine to the current release. Runs while this machine holds the update lock.
update() {
  local desired running image
  desired=$(value /pebble/release)
  running=$(running)
  [[ -n $desired && $desired != "$running" ]] || return 0
  value "/pebble/compose/$desired" > compose.yaml.next
  [[ $(head -n 1 compose.yaml.next) == "# release $desired" ]] || die "etcd holds no Compose file for release $desired"

  # The leader's machine updates its database after every other machine that is awake, so a
  # rolling update of the database moves the leader's role once.
  if database_changes && leads && others_behind "$desired"; then
    say "this machine leads, so it updates its database after the other machines"
    rm compose.yaml.next
    return
  fi

  for image in $(compose_for compose.yaml.next config --images); do
    # A tag never moves, so an image already here is not fetched again, and going back to an
    # earlier release works while the registry is unreachable.
    if ! docker image inspect "$image" > /dev/null 2>&1 && ! docker pull --quiet "$image" > /dev/null; then
      rm compose.yaml.next
      echo $(($(date +%s) + 60)) > "$state/retry-$desired"
      log "could not fetch $image; this machine still runs ${running:-nothing} and tries again in a minute"
      return
    fi
  done

  log "updating from ${running:-nothing} to $desired"
  if database_changes && leads; then hand_off_leadership; fi
  [[ ! -f compose.yaml ]] || mv compose.yaml compose.yaml.previous
  mv compose.yaml.next compose.yaml
  if start; then
    rm -f compose.yaml.previous
    report
    log "runs $desired, and nginx answers /api/ready"
    renew_keeper
    return
  fi

  log "release $desired did not become ready here. Last lines of its log:"
  docker compose logs --tail 40 api web || true
  if [[ ! -f compose.yaml.previous ]]; then
    log "this machine ran no release before, so it is left as it is"
  elif mv compose.yaml.previous compose.yaml && start; then
    log "this machine is back on $running"
  else
    log "this machine did not come back on $running either: it is out of service"
  fi
  # A machine that woke behind does not serve what it ran before it slept.
  [[ ! -f $state/woke ]] || docker compose stop api web
  report
  if runs_elsewhere "$desired"; then
    echo $(($(date +%s) + RETRY_SECONDS)) > "$state/retry-$desired"
    log "another machine runs $desired, so the trouble is this machine's own: it tries again in $((RETRY_SECONDS / 60)) minutes"
  else
    take_back "$desired"
  fi
}

# Patroni does not repair a replica whose leader has already removed the WAL it needs, which is
# what happens to a machine that slept longer than the leader keeps WAL for it. Such a replica
# never streams again, so one whose Postgres runs but has not streamed for a while, all that
# time with a leader that answers as the leader, copies the leader's data afresh. While the
# leader's machine is down no replica streams; copying then would leave this machine with nothing.
mend() {
  local status leader since
  status=$(curl -sf --max-time 3 "$(patroni_url)/patroni") || return 0
  leader=$(curl -sf --max-time 3 "$(patroni_url)/cluster" | jq -r '.members[] | select(.role == "leader") | .api_url') || leader=
  if [[ $(jq -r .role <<< "$status") != replica || ! $(jq -r .state <<< "$status") =~ ^(running|streaming|in\ archive\ recovery)$ ||
    $(jq -r '.replication_state // ""' <<< "$status") == streaming || -z $leader ]] ||
    ! curl -sf -o /dev/null --max-time 3 "${leader%/patroni}/primary"; then
    rm -f "$state/stuck-since"
    return
  fi
  [[ -f $state/stuck-since ]] || date +%s > "$state/stuck-since"
  since=$(cat "$state/stuck-since")
  (($(date +%s) - since >= STUCK_SECONDS)) || return 0
  log "this replica has not streamed from the leader for ${STUCK_SECONDS}s: it copies the leader's data afresh"
  rm -f "$state/stuck-since"
  curl -sf --max-time 10 -u "pebble:$DB_PASSWORD" -H 'Content-Type: application/json' -d '{"force": true}' \
    "$(patroni_url)/reinitialize" > /dev/null || log "Patroni refused to copy the leader's data afresh"
}

turn() {
  local desired running retry
  if ! desired=$(value /pebble/release 2> /dev/null); then
    say "etcd cannot be reached; nothing is decided until it can"
    return
  fi
  running=$(running)
  report
  if [[ -z $desired ]]; then
    say "no release is recorded yet: this machine stays as it is"
    mend
    return
  fi
  if [[ $desired == "$running" ]]; then
    # A machine that stopped serving because it was behind serves again, also when what it ran
    # became current by a release being taken back.
    if [[ -f $state/woke ]]; then
      docker compose start api web
      rm "$state/woke"
    fi
    say "runs $running, the current release"
    mend
    return
  fi
  if [[ -f $state/woke ]]; then
    say "this machine was away and runs ${running:-nothing}, not $desired: it serves again once it has caught up"
    docker compose stop api web
  fi
  retry=$(cat "$state/retry-$desired" 2> /dev/null || echo 0)
  (($(date +%s) >= retry)) || return 0
  # The lock's lease ends 30 s after this machine stops renewing it, so a machine that dies or
  # falls asleep while it updates holds up the others for no longer than that.
  etcd lock --ttl=30 pebble-update "$0" update
}

run() {
  local last now
  require PEBBLE_DIR DOCKER_SOCKET
  trap 'exit 0' TERM INT
  # A machine that has just started counts as one that woke: it may have missed releases.
  touch "$state/woke"
  while true; do
    "$0" turn || log "this turn failed; the next one tries again"
    last=$(date +%s)
    sleep "$TURN_SECONDS" &
    wait $!
    # The clock jumps forward over a suspend, so a pause between turns far longer than the
    # few seconds asked for means this machine was asleep. (A turn itself may take minutes,
    # waiting for its turn to update.)
    now=$(date +%s)
    ((now - last <= AWAKE_SECONDS)) || touch "$state/woke"
  done
}

release() {
  local sha=$1 file previous current key
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || die "usage: keeper release <full commit sha> < compose.yaml"
  file=$(mktemp)
  cat > "$file"
  [[ $(head -n 1 "$file") == "# release $sha" ]] || die "the Compose file on stdin is not the one of release $sha"
  etcd put "/pebble/compose/$sha" < "$file" > /dev/null
  rm "$file"
  current=$(value /pebble/release)
  if [[ $current != "$sha" ]]; then
    [[ -z $current ]] || etcd put /pebble/previous "$current" > /dev/null
    etcd put /pebble/release "$sha" > /dev/null
  fi
  # Only the current release and the one a failure goes back to are kept.
  previous=$(value /pebble/previous)
  for key in $(etcd get --prefix --keys-only /pebble/compose/); do
    [[ $key == "/pebble/compose/$sha" || $key == "/pebble/compose/$previous" ]] || etcd del "$key" > /dev/null
  done
  log "$sha is the current release; the one before it is ${previous:-none}"
}

status() {
  local name release age
  echo "current release: $(value /pebble/release)"
  echo "previous:        $(value /pebble/previous)"
  while read -r name release age; do
    if ((age <= AWAKE_SECONDS)); then
      printf '  %-12s runs %s\n' "$name" "$release"
    else
      printf '  %-12s runs %s, silent for %ss: asleep or off\n' "$name" "$release" "$age"
    fi
  done < <(machines)
}

rolled_out() {
  local name release age
  [[ $(value /pebble/release) == "$1" ]] || return 2
  while read -r name release age; do
    if [[ $release != "$1" ]] && ((age <= AWAKE_SECONDS)); then return 1; fi
  done < <(machines)
}

mkdir -p "$state"
[[ -z ${PEBBLE_DIR:-} ]] || cd "$PEBBLE_DIR"

case ${1:-} in
  run) run ;;
  turn) turn ;;
  update) update ;;
  release) release "${2:-}" ;;
  status) status ;;
  rolled-out) rolled_out "${2:-}" ;;
  *) die "usage: keeper run | release <sha> | status | rolled-out <sha>" ;;
esac
