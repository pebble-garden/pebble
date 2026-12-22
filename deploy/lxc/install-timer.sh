#!/bin/bash
# Run from a reviewed, root-owned copy alongside deploy-dev.sh.
set -euo pipefail
cd "$(dirname "$0")"
test -f /opt/pebble-dev/dev.env
test -f /opt/pebble-dev/compose.yaml
bash -n deploy-dev.sh
install -m 700 deploy-dev.sh /usr/local/sbin/pebble-deploy-dev
cat >/etc/systemd/system/pebble-deploy-dev.service <<'UNIT'
[Unit]
Description=Deploy the tested dev revision of Pebble
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target
[Service]
Type=oneshot
TimeoutStartSec=15min
Environment=GIT_TERMINAL_PROMPT=0
ExecStart=/usr/local/sbin/pebble-deploy-dev
UNIT
cat >/etc/systemd/system/pebble-deploy-dev.timer <<'UNIT'
[Unit]
Description=Watch GitHub for verified Pebble dev changes
[Timer]
OnBootSec=1min
OnUnitInactiveSec=90s
AccuracySec=5s
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pebble-deploy-dev.timer
systemctl start --no-block pebble-deploy-dev.service

# Report provider outages independently of API readiness. Never recycle a
# healthy database-backed API because an external service is unavailable.
cat >/etc/systemd/system/pebble-providers-dev.service <<'UNIT'
[Unit]
Description=Check configured Pebble dev providers
After=docker.service network-online.target
[Service]
Type=oneshot
WorkingDirectory=/opt/pebble-dev
TimeoutStartSec=90
ExecStart=/usr/bin/docker compose -p pebble-dev --env-file dev.env -f compose.yaml exec -T api node dist/backend/src/check-providers.js
UNIT
cat >/etc/systemd/system/pebble-providers-dev.timer <<'UNIT'
[Unit]
Description=Check dev integrations every fifteen minutes
[Timer]
OnActiveSec=5min
OnUnitInactiveSec=15min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pebble-providers-dev.timer
