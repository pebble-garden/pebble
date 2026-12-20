# Production on LXC 109

These files target the rebuild. Keep the multi-node DEPLOY_ENABLED variable unset and never run both deployment systems together. Use the accompanying ci.yml on the rebuilt branch. Protect main with required reviews and checks. Each passing main tip can run application code with production data access.

Run install.sh as root from a reviewed root-only directory on pebble-dev. Credentials live in /opt/pebble-prod/prod.env. Supply SMTP_URL in /opt/pebble-prod/providers.env using a root-only editor. Optional provider settings include MAIL_FROM, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and FCM_SERVICE_ACCOUNT_JSON. Never commit these files. Before public cutover the API uses a closed loopback port for SMTP. Run pebble-configure-resend as root to authenticate a sending key and restart the API. Never route public traffic until delivery works. Validate delivery before public use.

The service builds the latest passing main tip every time it changes. API and web listen through localhost ports 19080 and 19081. The installer allows only Oracle over wg-pebble via the existing socket units. Configure Caddy before DNS cutover. Public verification requires the production DNS switch. Rerun CI if verification timed out before cutover.

The previous images are restored on failed local checks. A migration may require manual database recovery. Inspect journalctl -u pebble-deploy-prod and the blocked revision before retrying. Local pre-deployment dumps under /opt/pebble-prod/backups are limited to five. Arrange offsite backups separately. This shares the host, disk and Docker daemon with dev.
