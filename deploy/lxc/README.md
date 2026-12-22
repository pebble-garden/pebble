# Temporary single-LXC rehearsal

Set REVISION to the full reviewed dev commit SHA and run setup.sh as root inside a dedicated Debian LXC with Git, OpenSSL, curl and Docker Compose v2+. The script checks out that exact revision for dev, generates credentials once under /opt/pebble-dev, and starts only the empty dev stack. It does not import live data. Run with CHECK_ONLY=1 from a repository checkout to render the Compose files locally without starting services.

| HTTPS host | Local HTTP upstream |
|---|---|
| dev.mobile.pebble.garden | 127.0.0.1:18081 |
| dev.pebble.garden | 127.0.0.1:18080 |

Caddy terminates TLS on Oracle. Only the two nginx ports go through the tunnel. Loopback inside an ordinary container points to that container. Forward the original Host, HTTPS scheme and WebSocket upgrades. Verify the proxy count following docs/DEPLOY.md and set HOPS in each env file before routing users. Keep Mailpit (18082) private. Dev captures email, including password reset links. Local SSH users can access loopback. Keep developer shells and Docker access off this guest before introducing sensitive data. Use a separate dev guest for shared shell access.

From /opt/pebble-dev, inspect dev with docker compose --env-file dev.env ps. Production is reserved for a separate cutover.

Before live traffic, configure real production SMTP, OAuth and backups, test a restore, and verify the migration and rollback plan in docs/DATA-MIGRATION.md. The single host lacks failover. Keep existing production DNS unchanged through rehearsal.

## Automatic dev deployment

The CI workflow runs checks on GitHub-hosted Linux runners for pull requests and dev pushes. The LXC uses outbound HTTPS to read the public repository and Actions results. It has no GitHub write token. Only the latest dev branch tip with a successful check job on its push can deploy. A newer push supersedes a pending release. Anyone with write access to dev can change the deployed application, so limit writes to trusted maintainers and protect the branch.

After initial setup, copy reviewed versions of install-timer.sh and deploy-dev.sh to a root-only directory on the LXC and run bash install-timer.sh from there. Repeat when changing these two files. The service runs the installed copy, never a script out of an incoming checkout. It checks every 90 seconds and retains the newest five pre-deployment Postgres dumps under /opt/pebble-dev/backups. Keep a separate off-host backup.

The service builds both images while the old app serves requests. It replaces the API and web containers in sequence, using the existing dev.env and Compose file. A brief interruption is possible. A failed local health check attempts to restore the previous images. Database migrations must remain backward compatible. Database dumps are never automatically restored over live writes.

GitHub waits up to 20 minutes for both sites to return the tested SHA from /dev-revision.txt and pass readiness checks. A public verification failure does not roll back a healthy local deployment. Diagnose with journalctl -u pebble-deploy-dev.service and systemctl list-timers pebble-deploy-dev.timer. To pause further deployments, stop the timer. To retry a failed check, rerun the workflow. For a code rollback, revert the offending change on dev.

## Rebuilding dev and checking integrations

Use Node 22 for local QA, as in CI. On a fresh host, set `REVISION` to the approved
40-character dev SHA. Prepare `/opt/pebble-dev/providers.env` outside Git, owned by
root with mode 0600. The bootstrap creates an empty file if omitted. Restore the
following from the team's secret manager, using single-quoted values in Compose
env-file syntax. Use a single line of JSON with escaped newlines for the FCM key.

```dotenv
GOOGLE_CLIENT_ID='replace-with-dev-client-id'
GOOGLE_CLIENT_SECRET='replace-with-dev-client-secret'
FCM_SERVICE_ACCOUNT_JSON='replace-with-dev-service-account-json'
```

Omit unused entries. Google requires both values and the authorized redirect
`https://dev.mobile.pebble.garden/api/auth/callback/google`. Keep dev SMTP pointed at
private Mailpit. Do not copy production secrets. For an existing installation,
preserve the live env files and any overrides. Compare the API env_file stanza
with the generated Compose file and add the reference only if missing. Do not
rerun bootstrap over a running deployment. Recreate the API after credential changes.

Reinstall the reviewed timer scripts after updating the API image. Check
`journalctl -u pebble-providers-dev.service` for SMTP handshake, Firebase token
exchange and Google discovery results. Disabled integrations are reported as
disabled. These checks do not send user messages or verify OAuth consent.
The public readiness path checks database access independently.

## Failed rollout recovery

A failed or interrupted rollout leaves `/opt/pebble-dev/blocked`. All automatic
rollouts pause until an operator verifies the running images, schema compatibility
and the timestamped dump in backups. Keep a copy before retrying. Never restore
over new writes automatically. If needed, test a restore in isolation and plan
a forward repair. Clear the marker only after resolving the issue, then restart
`pebble-deploy-dev.service`. The deployment service retains five dumps.

Migrations are append-only. The API verifies the first six files against pinned
digests when upgrading older ledgers and records SHA-256 for later migrations.
An image missing an applied migration will refuse to start. After a schema change
use a compatible repair image containing the full migration history.
