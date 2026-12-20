# Temporary single-LXC rehearsal

Run setup.sh as root inside a dedicated Debian LXC with Git, OpenSSL, curl and Docker Compose v2+. The script pins the reviewed rebuild revision for dev, generates credentials once under /opt/pebble-lxc, and starts only the empty dev stack. It does not import live data. Run with CHECK_ONLY=1 from a repository checkout to render the Compose files locally without starting services.

| HTTPS host | Local HTTP upstream |
|---|---|
| dev.mobile.pebble.captnuu.online | 127.0.0.1:18081 |
| dev.pebble.captnuu.online | 127.0.0.1:18080 |

Caddy terminates TLS on Oracle. Only the two nginx ports go through the tunnel. Loopback inside an ordinary container points to that container. Forward the original Host, HTTPS scheme and WebSocket upgrades. Verify the proxy count following docs/DEPLOY.md and set HOPS in each env file before routing users. Keep Mailpit (18082) private. Dev captures email, including password reset links. Local SSH users can access loopback. Keep developer shells and Docker access off this guest before introducing sensitive data. Use a separate dev guest for shared shell access.

From /opt/pebble-lxc, inspect dev with docker compose --env-file dev.env ps. Production is reserved for a separate cutover.

Before live traffic, configure real production SMTP, OAuth and backups, test a restore, and verify the migration and rollback plan in docs/DATA-MIGRATION.md. The single host lacks failover. Keep existing production DNS unchanged through rehearsal.

## Automatic dev deployment

The CI workflow runs checks on GitHub-hosted Linux runners for pull requests and dev pushes. The LXC uses outbound HTTPS to read the public repository and Actions results. It has no GitHub write token. Only the latest dev branch tip with a successful check job on its push can deploy. A newer push supersedes a pending release. Anyone with write access to dev can change the deployed application, so limit writes to trusted maintainers and protect the branch.

After initial setup, copy reviewed versions of install-timer.sh and deploy-dev.sh to a root-only directory on the LXC and run bash install-timer.sh from there. Repeat when changing these two files. The service runs the installed copy, never a script out of an incoming checkout. It checks every 90 seconds and retains the newest five pre-deployment Postgres dumps under /opt/pebble-lxc/backups. Keep a separate off-host backup.

The service builds both images while the old app serves requests. It replaces the API and web containers in sequence, using the existing dev.env and Compose file. A brief interruption is possible. A failed local health check attempts to restore the previous images. Database migrations must remain backward compatible. Database dumps are never automatically restored over live writes.

GitHub waits up to 20 minutes for both sites to return the tested SHA from /dev-revision.txt and pass readiness checks. A public verification failure does not roll back a healthy local deployment. Diagnose with journalctl -u pebble-deploy-dev.service and systemctl list-timers pebble-deploy-dev.timer. To pause further deployments, stop the timer. To retry a failed check, rerun the workflow. For a code rollback, revert the offending change on dev.
