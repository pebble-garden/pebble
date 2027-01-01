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
pnpm --filter @pebble/backend exec tsx tools/e2e.ts seed
if [[ ${1:-} == seed ]]; then exit 0; fi

# Both databases live on the same disposable tmpfs. No dump reaches the host disk.
db=("${stack[@]}" exec -T db)
source_db="e2e_$E2E_KEY"
target_db="restored_$E2E_KEY"
"${db[@]}" createdb -U pebble "$target_db"
"${db[@]}" pg_dump -U pebble -Fc "$source_db" |
  "${db[@]}" pg_restore -U pebble --exit-on-error --single-transaction -d "$target_db"

# Compare actual records, including photo bytes and migration history, without logging content.
for table in schema_migrations users profiles photo_bytes conversations messages events; do
  query="COPY (SELECT * FROM $table ORDER BY 1) TO STDOUT WITH (FORMAT binary)"
  before=$("${db[@]}" psql -Xq -U pebble -d "$source_db" -v ON_ERROR_STOP=1 -c "$query" | sha256sum)
  after=$("${db[@]}" psql -Xq -U pebble -d "$target_db" -v ON_ERROR_STOP=1 -c "$query" | sha256sum)
  if [[ "$before" != "$after" ]]; then echo "Restore mismatch in $table" >&2; exit 1; fi
done
echo 'Verified restored migrations, accounts, profiles, photos, conversations, messages and events.'
if [[ ${1:-} == restore ]]; then exit 0; fi

# Playwright starts the API on the restored copy, with no second seed.
pnpm --filter @pebble/frontend test:app
