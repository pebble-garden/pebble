#!/bin/bash
set -eu
psql -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB" -v db="$POSTGRES_DB" -v pass="$APP_PASS" <<'END'
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE ROLE pebble LOGIN PASSWORD :'pass';
GRANT CREATE ON DATABASE :"db" TO pebble;
GRANT USAGE, CREATE ON SCHEMA public TO pebble;
END
