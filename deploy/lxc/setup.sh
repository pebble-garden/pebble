#!/usr/bin/env bash
# Paste the entire file in a root Bash console in the Pebble LXC.
(
set -euo pipefail
umask 077
revision=${REVISION:-}
if [[ ${CHECK_ONLY:-0} == 1 ]]; then
  source_dir=$(git rev-parse --show-toplevel)
  base=$(mktemp -d)
else
  [[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo "Set REVISION to the reviewed dev commit"; exit 1; }
  [[ $EUID == 0 ]] || { echo "Use the LXC root console"; exit 1; }
  docker info >/dev/null
  docker compose version
  for tool in git curl openssl; do command -v "$tool" >/dev/null; done
  base=/opt/pebble-dev
  install -d -m 700 "$base"
  source_dir=$base/$revision
  if [[ ! -d $source_dir ]]; then
    git clone --no-checkout https://github.com/pebble-garden/pebble.git "$source_dir"
    (umask 022; git -C "$source_dir" checkout --detach "$revision")
  fi
  [[ $(git -C "$source_dir" rev-parse HEAD) == "$revision" && -z $(git -C "$source_dir" status --porcelain) ]]
fi
cd "$base"
cat > compose.yaml <<'YAML'
services:
  db:
    image: docker.io/postgis/postgis:17-3.5
    restart: unless-stopped
    environment:
      POSTGRES_PASSWORD: ${ADMIN_PASS:?}
      POSTGRES_DB: ${DB_NAME:?}
      APP_PASS: ${APP_PASS:?}
    volumes:
      - data:/var/lib/postgresql/data
      - ./init.sh:/docker-entrypoint-initdb.d/99-pebble.sh:ro
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -h 127.0.0.1 -U postgres -d "$$POSTGRES_DB"']
      interval: 5s
      timeout: 4s
      retries: 40
  mail:
    image: docker.io/axllent/mailpit:v1.35.1
    restart: unless-stopped
    ports: ["127.0.0.1:${MAIL_PORT:?}:8025"]
  api:
    restart: unless-stopped
    build:
      context: ${SRC:?}
      dockerfile: backend/Dockerfile
    depends_on:
      db: {condition: service_healthy}
      mail: {condition: service_started}
    env_file: ./providers.env
    environment:
      NODE_ENV: production
      DATABASE_URL: postgres://pebble:${APP_PASS:?}@db:5432/${DB_NAME:?}
      APP_URL: https://${MOBILE_HOST:?}
      CORS_ORIGINS: https://${WEB_HOST:?},https://localhost,capacitor://localhost
      AUTH_SECRET: ${AUTH_SECRET:?}
      TRUST_PROXY_HOPS: ${HOPS:?}
      SMTP_URL: ${SMTP_URL:?}
    healthcheck:
      test: [CMD, wget, -q, -O, /dev/null, http://127.0.0.1:3001/api/ready]
      interval: 5s
      timeout: 5s
      retries: 40
  web:
    restart: unless-stopped
    build:
      context: ${SRC:?}
      dockerfile: frontend/Dockerfile
    depends_on:
      api: {condition: service_healthy}
    ports:
      - "127.0.0.1:${WEB_PORT:?}:8080"
      - "127.0.0.1:${APP_PORT:?}:8081"
volumes:
  data:
YAML
cat > init.sh <<'SQL'
#!/bin/bash
set -eu
psql -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB" -v db="$POSTGRES_DB" -v pass="$APP_PASS" <<'END'
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE ROLE pebble LOGIN PASSWORD :'pass';
GRANT CREATE ON DATABASE :"db" TO pebble;
GRANT USAGE, CREATE ON SCHEMA public TO pebble;
END
SQL
chmod 755 init.sh
if [[ ! -e providers.env ]]; then touch providers.env; fi
chmod 600 providers.env
stage=dev
mobile=dev.mobile.pebble.garden
web=dev.pebble.garden
port=18080
if [[ ! -e $stage.env ]]; then
  cat > "$stage.env" <<ENV
COMPOSE_PROJECT_NAME=pebble-$stage
SRC=$source_dir
DB_NAME=pebble_$stage
ADMIN_PASS=$(openssl rand -hex 32)
APP_PASS=$(openssl rand -hex 32)
AUTH_SECRET=$(openssl rand -hex 32)
MOBILE_HOST=$mobile
WEB_HOST=$web
WEB_PORT=$port
APP_PORT=$((port+1))
MAIL_PORT=$((port+2))
HOPS=2
SMTP_URL=smtp://mail:1025
ENV
fi
stack=(docker compose -p "pebble-$stage" --env-file "$stage.env" -f compose.yaml)
"${stack[@]}" config -q
if [[ ${CHECK_ONLY:-0} == 1 ]]; then echo "Validated $stage in $base"; exit 0; fi
"${stack[@]}" up -d --build --wait --wait-timeout 240
for p in "$port" "$((port+1))"; do
  curl --retry 5 --retry-connrefused -fsS "http://127.0.0.1:$p/" -o /dev/null
  curl -fsS "http://127.0.0.1:$p/api/ready"
  echo " $stage port $p"
done
"${stack[@]}" exec -T db psql -U postgres -d "pebble_$stage" -c 'SELECT current_database(), postgis_version();'
)
