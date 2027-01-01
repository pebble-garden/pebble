#!/bin/bash
set -euo pipefail
umask 077
[[ $EUID == 0 && $(hostname -s) == pebble-dev ]]
base=/opt/pebble-prod
install -d -m700 "$base"
install -m600 compose.yaml "$base/compose.yaml"
install -m755 init.sh "$base/init.sh"
install -m700 deploy-prod.sh /usr/local/sbin/pebble-deploy-prod
install -m700 configure-resend /usr/local/sbin/pebble-configure-resend
cd "$base"
if [[ ! -f prod.env ]]; then
  if docker volume inspect pebble-prod_data >/dev/null 2>&1; then echo "Restore original credentials"; exit 1; fi
  cat > prod.env <<ENV
COMPOSE_PROJECT_NAME=pebble-prod
DB_NAME=pebble_prod
ADMIN_PASS=$(openssl rand -hex 32)
APP_PASS=$(openssl rand -hex 32)
AUTH_SECRET=$(openssl rand -hex 32)
ENV
fi
# Before cutover, fail closed without logging messages or sending to a test inbox.
if [[ ! -f providers.env ]]; then echo SMTP_URL=smtp://127.0.0.1:1 > providers.env; fi
docker compose --env-file prod.env config -q
docker compose --env-file prod.env up -d --wait db
docker compose --env-file prod.env exec -T db psql -U postgres -d pebble_prod -c 'SELECT current_database(),postgis_version()'
cat >/etc/systemd/system/pebble-deploy-prod.service <<'UNIT'
[Unit]
Description=Deploy verified Pebble main releases
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target
[Service]
Type=oneshot
TimeoutStartSec=15min
Environment=GIT_TERMINAL_PROMPT=0
ExecStart=/usr/local/sbin/pebble-deploy-prod
UNIT
cat >/etc/systemd/system/pebble-deploy-prod.timer <<'UNIT'
[Unit]
Description=Watch for verified Pebble main changes
[Timer]
OnBootSec=1min
OnUnitInactiveSec=90s
AccuracySec=5s
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pebble-deploy-prod.timer
# Reuse the socket proxy restricted to the WireGuard device, keeping dev online.
cat > /etc/systemd/system/pebble-prod-ingress.service <<'UNIT'
[Unit]
Description=Allow only Oracle to reach the production HTTP sockets over WireGuard
After=wg-quick@wg-pebble.service
Requires=wg-quick@wg-pebble.service
PartOf=wg-quick@wg-pebble.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/iptables -I INPUT 1 -i wg-pebble -s 10.77.0.1 -d 10.77.0.2 -p tcp -m multiport --dports 19080,19081 -j ACCEPT
ExecStop=-/usr/sbin/iptables -D INPUT -i wg-pebble -s 10.77.0.1 -d 10.77.0.2 -p tcp -m multiport --dports 19080,19081 -j ACCEPT
[Install]
WantedBy=wg-quick@wg-pebble.service
UNIT
systemctl daemon-reload
systemctl enable --now pebble-prod-ingress.service pebble-web@19080.socket pebble-web@19081.socket
