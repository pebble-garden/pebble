#!/bin/bash
# Installed by an operator. Never run a deployment script from the incoming checkout.
set -euo pipefail
umask 077
cd /opt/pebble-prod
exec 9>deploy.lock
flock -n 9 || exit 0
repo=https://github.com/pebble-garden/pebble.git
head_sha() { git ls-remote --exit-code "$repo" refs/heads/main | cut -f1; }
sha=$(head_sha)
[[ $sha =~ ^[a-f0-9]{40}$ ]]
if [[ -f blocked && $(cat blocked) == "$sha" ]]; then echo "Check failed rollout before retrying $sha"; exit 1; fi
if [[ -f deployed && $(cat deployed) == "$sha" ]]; then exit 0; fi

# Only a successful check in the canonical main push run qualifies. Never deploy a PR.
if ! python3 - "$sha" <<'PY'
import json, sys, urllib.request
sha = sys.argv[1]
def get(path):
    with urllib.request.urlopen('https://api.github.com/repos/pebble-garden/pebble/actions/'+path, timeout=20) as r:
        return json.load(r)
runs = get('workflows/ci.yml/runs?branch=main&event=push&per_page=1&head_sha='+sha)['workflow_runs']
if not runs: sys.exit(1)
r = runs[0]
if (r['head_sha'],r['head_branch'],r['event'],r['path'],r['head_repository']['full_name']) != (
        sha,'main','push','.github/workflows/ci.yml','pebble-garden/pebble'): sys.exit(1)
if r['conclusion'] not in (None,'success'): sys.exit(1)
jobs = get(f"runs/{r['id']}/attempts/{r['run_attempt']}/jobs")['jobs']
if not any(j['name']=='check' and j['conclusion']=='success' and j['head_sha']==sha for j in jobs):
    sys.exit(1)
print('Approved by', r['html_url'])
PY
then
  echo "No passing main check yet for $sha"
  exit 0
fi

stack=(docker compose -p pebble-prod --env-file prod.env -f compose.yaml)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
(umask 022; git clone --quiet --single-branch --branch main --depth=1 "$repo" "$tmp/src")
[[ $(git -C "$tmp/src" rev-parse HEAD) == "$sha" ]] || exit 0
cd "$tmp/src"
[[ ! -L frontend && ! -L frontend/public && ! -e frontend/public/prod-revision.txt && ! -L frontend/public/prod-revision.txt ]]
(umask 022; echo "$sha" > frontend/public/prod-revision.txt)
for svc in api web; do
  dir=backend
  if [[ $svc == web ]]; then dir=frontend; fi
  docker build --label "org.opencontainers.image.revision=$sha" -t "pebble-prod-$svc:candidate" -f "$dir/Dockerfile" .
done
cd /opt/pebble-prod
[[ $(head_sha) == "$sha" ]] || exit 0
if [[ -f deployed ]]; then
for svc in api web; do
  id=$(docker inspect --format '{{.Image}}' "$("${stack[@]}" ps -q "$svc")")
  docker image tag "$id" "pebble-prod-$svc:previous"
done
fi
mkdir -p backups
"${stack[@]}" exec -T db pg_dump -U postgres -d pebble_prod -Fc > "$tmp/backup.dump"
"${stack[@]}" exec -T db pg_restore --list < "$tmp/backup.dump" >/dev/null
mv "$tmp/backup.dump" "backups/$(date -u +%Y%m%dT%H%M%S)-$sha.dump"
[[ $(head_sha) == "$sha" ]] || exit 0
rollout() {
  for svc in api web; do
    docker image tag "pebble-prod-$svc:$1" "pebble-prod-$svc:latest" || return 1
    "${stack[@]}" up -d --no-deps --no-build --pull never --wait --wait-timeout 150 "$svc" || return 1
  done
  for svc in api web; do
    local running expected
    running=$("${stack[@]}" ps -q "$svc") || return 1
    expected=$(docker image inspect --format '{{.Id}}' "pebble-prod-$svc:$1") || return 1
    [[ -n $expected && $(docker inspect --format '{{.Image}}' "$running") == "$expected" ]] || return 1
  done
  for port in 19080 19081; do
    curl -fsS --max-time 8 "http://127.0.0.1:$port/" | grep -F 'id="root"' >/dev/null || return 1
    curl -fsS --retry 6 --retry-connrefused --max-time 8 "http://127.0.0.1:$port/api/ready" | grep -q '"status":"ok"' || return 1
    if [[ $1 == candidate ]]; then
      [[ $(curl -fsS --max-time 8 "http://127.0.0.1:$port/prod-revision.txt") == "$sha" ]] || return 1
    fi
  done
}
echo "$sha" > blocked
if ! rollout candidate; then
  echo "Restoring prior app images. Check database compatibility before retrying." >&2
  if [[ -f deployed ]]; then rollout previous; else "${stack[@]}" stop api web; fi
  exit 1
fi
echo "$sha" > "$tmp/deployed"
mv "$tmp/deployed" deployed
rm -f blocked
echo "Deployed $sha"
# Retain the newest five pre-deploy dumps.
ls -t backups/*.dump | tail -n +6 | xargs -r rm --
