#!/bin/bash
# Synthetic databases on a disposable runner. Never use real names or backup paths.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
prefix="test-pebble-$$"
ids=()
cleanup() {
  for id in "${ids[@]}"; do docker rm -f "$id" >/dev/null || true; done
  rm -rf -- "$tmp"
}
trap cleanup EXIT
sed "s/^prefix=pebble$/prefix=$prefix/" restore-test > "$tmp/restore"
sed -e "s|^base=.*|base=$tmp/backups|" -e "s|^restore=.*|restore=$tmp/restore|" -e "s/^prefix=pebble$/prefix=$prefix/" backup > "$tmp/backup"
chmod 700 "$tmp/restore"
grep -Fxq "base=$tmp/backups" "$tmp/backup"
for stage in prod dev; do
  name="$prefix-$stage-db-1"
  db="pebble_$stage"
  ids+=("$(docker run -d --rm --network none --name "$name" -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB="$db" postgis/postgis:17-3.5)")
  for i in {1..60}; do
    if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d "$db" >/dev/null; then break; fi
    sleep 1
  done
  docker exec -i "$name" psql -X -h 127.0.0.1 -U postgres -d "$db" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE pebble LOGIN;
GRANT CREATE ON SCHEMA public TO pebble;
SET ROLE pebble;
CREATE TABLE schema_migrations(name text);
INSERT INTO schema_migrations VALUES ('test');
CREATE TABLE users(id int PRIMARY KEY);
CREATE TABLE photos(id int REFERENCES users, content bytea);
INSERT INTO users VALUES (1);
INSERT INTO photos VALUES (1, decode('ff00ab','hex'));
SQL
  mkdir -p "$tmp/backups/$stage"
  touch -d '8 days ago' "$tmp/backups/$stage/$stage-old.dump"
done
docker exec "$name" psql -U postgres -d "$db" -c 'INSERT INTO users VALUES (2)'
bash "$tmp/backup" | tee "$tmp/results"
grep -qx users=1 "$tmp/results"
grep -qx users=2 "$tmp/results"
[[ $(grep -cx photos=1 "$tmp/results") == 2 ]]
for stage in prod dev; do
  (cd "$tmp/backups/$stage"; test ! -e "$stage-old.dump"; sha256sum -c *.sha256)
done
printf corrupt > "$tmp/invalid"
if "$tmp/restore" dev "$tmp/invalid"; then exit 1; fi
echo 'Corrupt archive rejected'
