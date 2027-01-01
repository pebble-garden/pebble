#!/usr/bin/env bash
set -euo pipefail
# Supply no developer environment file, connection URL, volume or project name.
E2E_KEY=$(node -p "crypto.randomBytes(16).toString('hex')")
export E2E_KEY
stack=(docker compose --env-file /dev/null -f scripts/e2e.yaml -p "pebble-e2e-$E2E_KEY")
trap '"${stack[@]}" down --volumes' EXIT
"${stack[@]}" up --wait -d
address=$("${stack[@]}" port db 5432)
[[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]]
export E2E_DB_PORT="${address##*:}"
if [[ ${1:-} == seed ]]; then
  pnpm --filter @pebble/backend exec tsx tools/e2e.ts seed
else
  pnpm --filter @pebble/frontend exec playwright test -c tests/app/playwright.config.ts
fi
