#!/usr/bin/env bash
# Runs on a node. deploy/rollout.sh pipes it over SSH after putting the release's Compose file
# at ~/pebble/compose.yaml.next. It fetches the release's images, switches the node to them and
# waits until nginx answers for the API behind it. A release that does not get there is taken
# off the node again, so a bad release costs one node a few minutes and not its service.
set -euo pipefail

# Compose's --wait sees both health checks pass: /api/health on the API itself and /healthz on
# nginx. The request afterwards takes the path between the two. nginx may hold the address of
# the previous API container for a few seconds, hence the retries.
start() {
  docker compose up -d --wait --wait-timeout 180 || return
  for _ in {1..30}; do
    docker compose exec -T web wget -q -O /dev/null http://127.0.0.1:8080/api/health < /dev/null && return
    sleep 1
  done
  return 1
}

# A function, called on the last line: bash has then read the whole script from stdin before it
# runs any of it, so no command can swallow the rest.
main() {
  cd ~/pebble

  local image
  for image in $(docker compose -f compose.yaml.next config --images); do
    # A tag is a commit SHA and never moves, so an image already on the node is not fetched
    # again, and a rollback works while the registry is unreachable.
    if ! docker image inspect "$image" > /dev/null 2>&1 && ! docker pull --quiet "$image"; then
      rm compose.yaml.next
      echo "Could not fetch $image. This node still runs its previous release." >&2
      exit 1
    fi
  done

  [[ ! -f compose.yaml ]] || mv compose.yaml compose.yaml.previous
  mv compose.yaml.next compose.yaml
  if start; then
    rm -f compose.yaml.previous
    echo "Healthy: nginx answers for the API."
    return
  fi

  echo "The release did not become healthy. Last lines of its log:" >&2
  docker compose logs --tail 40 api web >&2
  if [[ ! -f compose.yaml.previous ]]; then
    echo "This node had no release before, so it is left as it is." >&2
  elif mv compose.yaml.previous compose.yaml && start; then
    echo "This node is back on its previous release." >&2
  else
    echo "This node did not come back on its previous release either. It is out of service." >&2
  fi
  exit 1
}

main
