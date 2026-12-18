# Deploying Pebble

How production is set up, deployed to, rolled back and restored. Everything it runs is a Compose
stack from `deploy/`, started with `docker compose` on Docker Engine or Podman.

## Values the team must decide

Nothing in `deploy/` depends on the answers. Each one ends up as a value in one place.

- [ ] **Which machines are nodes** → `DEPLOY_NODES` and one Pangolin target each. Only machines
      on the database's LAN that are on whenever a merge lands: a node that is off stops the
      rollout before it starts.
- [ ] **Which server hosts Postgres** → `DB_LISTEN` there, and the host in every node's
      `DATABASE_URL`.
- [ ] **Which always-on machines run Garage** → `GARAGE_REPLICATION_FACTOR` (3 from three
      machines up) and the nodes' `S3_ENDPOINT`.
- [ ] **Docker or Podman**, per machine → only [Prerequisites](#prerequisites) differs.
- [ ] **Offsite backup target**, Backblaze B2 or Cloudflare R2 → the five `BACKUP_S3_*` values.
- [ ] **Proxy hop count** → `TRUST_PROXY_HOPS`. 2 is expected;
      [measure it](#measuring-trust_proxy_hops) before launch.
- [ ] **How the CI runner reaches the nodes** (same LAN, jump host, tailnet) → `DEPLOY_SSH_CONFIG`.
- [ ] **Public hostnames**, one for the public site and one for the signed-in app → `APP_URL`
      (the app's), `CORS_ORIGINS` (the site's), the two Pangolin resources, Google's redirect URI.
- [ ] **Images public or private** in the registry → whether each node logs in to pull.

Two things here are larger than a value, and both are to be reworked (see the hosting entry
under "Open questions" in [REBUILD.md](REBUILD.md)):

- **`deploy/db/` is a single Postgres server.** While that machine is down the app is down, and
  losing it means [restoring](#restore-the-database) a backup up to a day old. The intended
  hosting replicates the database across the machines instead. That stack is what changes: a
  node knows only its `DATABASE_URL`, and the backup script dumps whichever server its `PG*`
  variables name.
- **A node must be on whenever a merge lands.** The rollout pushes over SSH and stops when a
  node cannot be reached, so a machine that is sometimes off cannot be a node as this is built.

## The machines

| Machine | Runs | Stack | Listens on |
| --- | --- | --- | --- |
| VPS | Pangolin, the only public entry point | Pangolin's own install | the internet, 443 |
| Database server | Postgres 17 + PostGIS, the backup job | `deploy/db/` | the LAN: `DB_LISTEN` |
| Garage machines, always on | one member of the photo store each | `deploy/garage/` | the LAN: 3900 (S3), 3901 (cluster) |
| Nodes, on the database's LAN | `web` (nginx) and `api` | `deploy/node/`, put there by the rollout | `WEB_LISTEN` and `APP_LISTEN`, for the Pangolin site connector |

A request goes browser → Pangolin (TLS) → Newt tunnel → nginx on a node → API → Postgres and
Garage. One machine may hold several roles: the stacks have their own project names
(`pebble-node`, `pebble-db`, `pebble-garage`) and do not collide with each other or with the
development stack.

## Prerequisites

Every command here is `docker` or `docker compose`; both engines provide them. Compose must be
2.23.1 or newer: the Garage stack carries its configuration inline.

**Docker Engine** with the Compose plugin: `sudo systemctl enable --now docker`, and the user
that runs the stack in the `docker` group. Set `"log-driver": "local"` in
`/etc/docker/daemon.json`; the default driver never rotates container logs.

**Podman**, rootless, as the user that runs the stack, with `podman-docker` (the `docker`
command) and `docker-compose` (Podman runs it for `docker compose`). Containers come back
after a reboot only with all three of these:

```sh
systemctl --user enable --now podman.socket      # what Compose talks to
systemctl --user enable podman-restart.service   # starts `restart: always` containers at boot
sudo loginctl enable-linger "$USER"              # runs the user's services without a login
```

Podman keeps registry logins under `/run`, where a reboot deletes them. If the images are
private, log in with `podman login --authfile ~/.config/containers/auth.json ghcr.io`.

On either engine, reboot each machine once before launch and check that `docker ps` shows its
containers again without anyone logging in.

**Nodes** also need `bash`, an SSH server and a user the deploy key can log in as; that user
runs the containers. **The CI runner** needs `docker` with Compose, `bash` and `ssh`. Keep
clocks synchronised everywhere: S3 signatures and sessions depend on them.

## First-time setup

In this order. The files to fill in are the `.env.example` next to each stack; every variable is
listed [below](#production-variables).

### 1. Database server

```sh
git clone https://github.com/pebble-garden/pebble.git && cd pebble/deploy/db
cp .env.example .env && chmod 600 .env    # fill it in
docker compose up -d --build
```

Allow the port in `DB_LISTEN` from the nodes only; the connection is not encrypted and is meant
for a trusted LAN. The server is sized for about 2 GB of memory; with more to give, raise the
three memory settings in `compose.yaml`. `docker ps` shows `backup` as unhealthy until the first
deploy has created the tables, because an empty database is not backed up.

### 2. Garage

On every Garage machine, with the same `GARAGE_RPC_SECRET` and `GARAGE_REPLICATION_FACTOR`:

```sh
cd pebble/deploy/garage
cp .env.example .env && chmod 600 .env    # fill it in
docker compose up -d --wait
alias garage='docker compose exec garage /garage'
garage node id        # prints <id>@<address>:3901
```

Then once, on any one of them. The node id comes first in `layout assign`, and its first 16
characters are enough there. `-z` names the site, shared by machines in one place; `-c` is the
disk space Garage may use on that machine, such as `20G`.

```sh
garage node connect <id>@<address>:3901                  # for each of the other machines
garage status                                            # every machine listed as healthy
garage layout assign <id> -z home -c <capacity> -t <name>   # for each machine
garage layout show
garage layout apply --version 1
garage bucket create pebble
garage key create pebble-api
garage bucket allow --read --write pebble --key pebble-api
garage key create pebble-backup
garage bucket allow --read pebble --key pebble-backup
```

`key create` prints the key id and secret (`garage key info --show-secret <name>` shows them
again). `pebble-api` goes into every node's `.env`, `pebble-backup` into the database server's.
Any member answers S3 requests; nodes are pointed at one of them, so when that machine is down,
change `S3_ENDPOINT` to another member and run `docker compose up -d` on each node.

With replication factor 3, one member can be down and everything works; with two down, reads
and uploads fail until one is back. With factor 2 on two machines, one down still reads but
does not accept uploads. The factor cannot be changed once photos are stored.

### 3. GitHub

- Create the environment **`production`** with the variables and secret in the
  [table below](#github). Required reviewers on it turn every deploy into an approval.
- Make the deploy key: `ssh-keygen -t ed25519 -N '' -f pebble-deploy`. The private half is the
  secret `DEPLOY_SSH_KEY`; the public half goes into `~/.ssh/authorized_keys` on every node.
- `DEPLOY_SSH_KNOWN_HOSTS` is the output of `ssh-keyscan -t ed25519 <node> …`, run from where
  the runner will connect and compared with `/etc/ssh/ssh_host_ed25519_key.pub` on each node.
  A node whose key is not in it is refused.
- `DEPLOY_SSH_CONFIG` holds whatever `ssh` needs to reach the nodes by the names in
  `DEPLOY_NODES`. With a jump host, the key must be authorised there and its host key listed too:

  ```
  Host node-a
    HostName 192.168.1.21
  Host node-b
    HostName 192.168.1.22
  Host node-*
    User pebble
    ProxyJump pebble@vps.example.org
  ```

- The first release creates the packages `pebble-api` and `pebble-web` under the organisation.
  Make them public, or give every node a token with `read:packages` and `docker login ghcr.io`.

### 4. Each node

```sh
mkdir -m 700 ~/pebble
# put deploy/node/.env.example there as ~/pebble/.env, fill it in, chmod 600
```

Values under "API" in that file must be the same on every node. Install the Pangolin site
connector (Newt) on the node with host networking, so it reaches nginx on `127.0.0.1:8080`
(the public site) and `127.0.0.1:8081` (the signed-in app).
The node gets its `compose.yaml` and images from the first rollout; add it to `DEPLOY_NODES`
once its `.env` is in place.

### 5. Pangolin resources

nginx serves two sites, so there are two HTTPS resources: the public site's hostname goes to
port 8080 and the signed-in app's hostname to port 8081. Both proxy `/api` to the same API. On
each of them:

- **Authentication off** (no SSO, password or PIN on the resource). The app signs users in
  itself, and neither the API nor the mobile app can pass Pangolin's login page.
- **One target per node**: the node's site, `http`, `127.0.0.1`, port 8080 or 8081.
- **Health check on every target**: `GET /api/health`, expect 200, every 5 seconds. It passes
  only when nginx and the API behind it both answer, which is what takes a node out of rotation
  while it is being updated.
- **Sticky sessions on** when there is more than one node. During a rollout the nodes serve
  different builds, and a page must load its scripts from the node that served the page.
- **WebSocket** needs no setting. `/api/realtime` is upgraded by Pangolin and by nginx.

| Hop | `X-Forwarded-For` | `X-Forwarded-Proto`, `Host` |
| --- | --- | --- |
| Pangolin (Traefik) | replaces what the client sent with the client's address | sets `https`, keeps the public hostname |
| Newt tunnel | untouched | untouched |
| nginx (`web`) | appends the address the request reached it from | passes both on |
| API | takes the entry `TRUST_PROXY_HOPS` from the right as the client | does not read them |

The first row is Traefik's default and has not been checked against a running Pangolin. The
measurement below settles it.

### 6. First deploy

Set the repository variable `DEPLOY_ENABLED` to `true` and merge to `main`, or run the deploy by
hand ([Deploy](#deploy)). Then:

1. [Measure `TRUST_PROXY_HOPS`](#measuring-trust_proxy_hops).
2. Sign up in the app with a real address: the confirmation mail must arrive, and its link must
   open the app's hostname.
3. In the browser's network tab, `/api/realtime` must show status 101.
4. On the database server: `docker compose exec backup backup now`, then `backup list`.

### Measuring `TRUST_PROXY_HOPS`

The API rate-limits by client address and takes that address from `X-Forwarded-For`. Too low a
count and every user shares one address; too high and anyone can pick their own.

1. From a connection whose public address you know, open `https://<app hostname>/api/health`.
2. On the node that answered: `cd ~/pebble && docker compose logs --tail 20 web`. nginx logs the
   header exactly as the API receives it:

   ```
   2026-12-18T00:47:16+00:00 GET /api/health 200 15 0.001 forwarded="203.0.113.7, 172.18.0.1"
   ```

3. Count from the right until you reach your address. Here it is second, so `TRUST_PROXY_HOPS=2`.
   (The last entry is what nginx saw the tunnel as, usually the container network's gateway.)
4. Repeat with a forged header: `curl -H 'X-Forwarded-For: 198.51.100.99' https://<app hostname>/api/health`.
   Your address must still be at the same place from the right. If the forged one took it, the
   proxy in front passes client headers through: fix that, do not lower the count.

Set the value in every node's `.env` and run `docker compose up -d` there. Measure again after
any change in front of nginx, such as putting Cloudflare before Pangolin.

## Production variables

### Node: `~/pebble/.env` (from `deploy/node/.env.example`)

| Variable | Value comes from |
| --- | --- |
| `WEB_LISTEN`, `APP_LISTEN` | Where the site connector reaches nginx for the public site and for the signed-in app; `127.0.0.1:8080` and `127.0.0.1:8081` with Newt on the node |
| `DATABASE_URL` | `postgres://pebble:<POSTGRES_PASSWORD>@<DB_LISTEN>/pebble`, from the database server's `.env` |
| `APP_URL` | The signed-in app's public origin, `https://<app hostname>`. The API is under it at `/api` |
| `CORS_ORIGINS` | The public site's origin, `https://<public site hostname>`, followed by the Android app's two origins from the example |
| `TRUST_PROXY_HOPS` | [Measured](#measuring-trust_proxy_hops) |
| `AUTH_SECRET` | `openssl rand -base64 48`, once; changing it signs everyone out |
| `SMTP_URL` | Resend API key: `smtps://resend:<key>@smtp.resend.com:465`. With `smtp://` on port 465 no mail is sent; left empty, mail is only printed to the API log |
| `MAIL_FROM` | An address on the domain verified with Resend |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client of type "Web application", redirect URI `<APP_URL>/api/auth/callback/google`. Empty: no Google sign-in |
| `FCM_SERVICE_ACCOUNT_JSON` | The key file of a service account of the Firebase project whose `google-services.json` the Android app is built with (Firebase console, Project settings, Service accounts, "Generate new private key"). The whole file on one line, in single quotes: `FCM_SERVICE_ACCOUNT_JSON='{"type":"service_account",…}'`. A value that is not such a file stops the API at start. Empty: phones still register, and no push notification is sent |
| `S3_ENDPOINT` | `http://<a Garage machine>:3900` |
| `S3_REGION`, `S3_BUCKET` | `garage`, `pebble` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `garage key create pebble-api` |
| `PHOTON_URL` | Optional: the base URL of a [Photon](https://github.com/komoot/photon) geocoder, which the area picker's place search asks. Unset: the public `https://photon.komoot.io`, free under a fair-use policy and without a guarantee. The nodes call it over HTTPS |
| `DASHBOARD_ADMIN_USER_IDS` | The `users.id` of each person who may see everyone's activity on `/dashboard`, separated by commas. Empty: nobody |

### Database server: `deploy/db/.env`

| Variable | Value comes from |
| --- | --- |
| `DB_LISTEN` | The server's LAN address and a port, e.g. `192.168.1.10:5432` |
| `POSTGRES_PASSWORD` | `openssl rand -hex 32`, once, before the first start |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION` | B2: `https://s3.<region>.backblazeb2.com` and that region. R2: `https://<account id>.r2.cloudflarestorage.com` and `auto` |
| `BACKUP_S3_BUCKET` | A private bucket made for this. On B2, set its lifecycle to "keep only the last version", or deleted files are kept and billed |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | A key limited to that bucket: read, write, delete |
| `BACKUP_RETENTION_DAYS` | 30 unless decided otherwise |
| `BACKUP_HEARTBEAT_URL` | Optional: the ping URL of a dead-man's-switch monitor |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | As on the nodes |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | `garage key create pebble-backup` |

### Garage machine: `deploy/garage/.env`

| Variable | Value comes from |
| --- | --- |
| `GARAGE_ADDRESS` | This machine's LAN address |
| `GARAGE_RPC_SECRET` | `openssl rand -hex 32`, once, the same on every machine |
| `GARAGE_REPLICATION_FACTOR` | 3 with three or more machines, 2 with two |

### GitHub

| Name | Kind | Value comes from |
| --- | --- | --- |
| `DEPLOY_ENABLED` | repository variable | `true` once everything above is in place. While it is unset, a merge to `main` runs the checks and neither publishes nor deploys |
| `DEPLOY_NODES` | variable of `production` | SSH destinations of the nodes, in rollout order, separated by spaces or newlines |
| `DEPLOY_SSH_KEY` | secret of `production` | Private half of the deploy key |
| `DEPLOY_SSH_KNOWN_HOSTS` | variable of `production` | `ssh-keyscan` of the nodes, and of the jump host if there is one |
| `DEPLOY_SSH_CONFIG` | variable of `production`, optional | `ssh_config` lines: addresses, users, ports, a jump host |
| `VITE_MAP_STYLE_URL` | repository variable, optional | The MapLibre style of the area picker's map. Unset: OpenFreeMap's `https://tiles.openfreemap.org/styles/liberty`. Browsers fetch the style and its tiles themselves |

`VITE_*` values are compiled into the web image when CI builds it. They are not read on the
nodes, and changing one takes a new release.

## Deploy

With the repository variable `DEPLOY_ENABLED` set to `true`, a merge to `main` deploys. CI
(`.github/workflows/ci.yml`) runs the checks, builds the two images, pushes them as
`ghcr.io/<owner>/pebble-api:<commit sha>` and `pebble-web:<commit sha>`, then calls `deploy.yml`,
which runs `deploy/rollout.sh <sha>`:

1. Every node is checked over SSH first. If one cannot be reached, nothing is changed.
2. One node at a time: its `~/pebble/compose.yaml` is replaced by the release's, the images are
   pulled, the containers restarted, and the rollout waits until both health checks pass and
   nginx answers `/api/health` for the API behind it.
3. If a node does not get there, its log is printed, that node is put back on its previous
   release, and the rollout stops. The nodes after it are never touched. The run fails and its
   last lines say which node runs what.

Expect each node to be away for about ten seconds while it switches. Requests in flight on that
node are cut and its WebSockets close, so with one node a deploy is a short outage and with two
it is not. The API applies pending migrations when it starts, which is why they have
[rules](#migrations-during-a-rolling-deploy).

The same from a laptop that can reach the nodes with its own SSH configuration:

```sh
IMAGE_REPOSITORY=ghcr.io/pebble-garden DEPLOY_NODES="node-a node-b" deploy/rollout.sh <full sha>
```

To change a node's `.env`, edit it and run `docker compose up -d` in `~/pebble`, one node at a
time. To add a node, set it up as [above](#4-each-node), add it to `DEPLOY_NODES`, redeploy the
current SHA, then add its Pangolin target. A node that was off during deploys still runs an old
release: redeploy before giving it traffic again.

The database and Garage stacks are not part of the rollout. To update one, `git pull` on that
machine and run its `docker compose up` line again.

## Roll back

Rolling back is deploying an earlier SHA:

```sh
gh workflow run deploy.yml -f sha=<full sha>
```

`grep image: ~/pebble/compose.yaml` on a node shows what it runs, and a failed rollout prints
the SHA the node was on. Only commits whose CI run published images can be deployed. Images
already on a node are not pulled again, so going back to the previous release works with the
registry unreachable.

A rollback does not undo migrations. The earlier release has to work with the newer schema,
which the migration rules guarantee for one release back.

## Backups and restore

The `backup` container on the database server runs once a day at 09:00 UTC, retries every hour
until it succeeds, and writes to the offsite bucket over HTTPS:

| Offsite path | Content | Kept |
| --- | --- | --- |
| `db/pebble-<time>.dump` | `pg_dump` archive of the whole database, read back before upload | `BACKUP_RETENTION_DAYS` |
| `photos/` | mirror of the photo bucket | while the photo exists |
| `photos-removed/<time>/` | photos deleted or replaced since the previous run | `BACKUP_RETENTION_DAYS` |

Photos are mirrored offsite because Garage's replication is not a backup: it copies a mistaken
delete to every member as faithfully as an upload.

Losing the database server loses what was written since the last backup, up to a day. The dumps
hold email addresses and password hashes and are not encrypted by this job, so the bucket must
be private; both providers encrypt at rest.

```sh
cd pebble/deploy/db
docker ps                                      # backup is (healthy) while today's backup is offsite
docker compose logs --tail 50 backup
docker compose exec backup backup now          # take one immediately
docker compose exec backup backup list         # the dumps offsite
```

### Restore the database

On a replacement server, first set it up as in [step 1](#1-database-server) with the same
backup settings. Its backup job uploads nothing while the database is empty.

1. Stop the API on every node: `cd ~/pebble && docker compose stop api`. The restore refuses to
   run while anything is connected to the database.
2. On the database server: `docker compose exec backup backup restore-db`, or with a name from
   `backup list` for an older dump. The dump is loaded into a new database, which then takes the
   name `pebble`; the database it replaces is kept as `pebble_replaced_<time>`.
3. If the server's address or password changed, update `DATABASE_URL` on every node.
4. Start the API: `docker compose up -d` on every node. It applies any migration newer than
   the dump.
5. When the app has been checked, drop the kept database:
   `docker compose exec db psql -U pebble -d postgres -c 'drop database pebble_replaced_<time>'`.

### Restore the photos

After rebuilding Garage as in [step 2](#2-garage), put the new keys into the `.env` files and run
`docker compose up -d` on the nodes and on the database server. Then:

```sh
garage bucket allow --write pebble --key pebble-backup     # on a Garage machine
docker compose exec backup backup restore-photos           # on the database server
garage bucket deny --write pebble --key pebble-backup
```

While the bucket is empty and the mirror is not, the backup job stops before the photos and
reports failure, so a rebuilt cluster never empties the mirror.

To bring back single photos that were deleted, use rclone through the job, which knows both
stores as `offsite:` and `photos:` (write access as above):

```sh
docker compose exec backup backup rclone lsf -R offsite:<bucket>/photos-removed
docker compose exec backup backup rclone copyto offsite:<bucket>/photos-removed/<time>/<key> photos:pebble/<key>
```

Run a restore onto a scratch machine after launch and after every Postgres upgrade. A backup
that has never been restored is a guess.

## Migrations during a rolling deploy

While a rollout runs, the new API has already migrated the database and the old API is still
serving from it. After a failed rollout or a rollback that lasts until someone acts. So:

**Every migration must leave the previous release working.**

- Add freely: tables, indexes, nullable columns, columns with a default.
- Do not, in the release that stops using something, also remove it. Dropping or renaming a
  column or table, adding `NOT NULL` to a column the previous release does not fill, or
  narrowing a type or constraint takes two releases: the first stops depending on the old
  shape, the second changes it.
- Keep a migration under a minute. It runs in a transaction while the API starts, and a node
  that is not healthy two minutes after starting is put back on its previous release. Move or
  backfill large amounts of data from a job, in batches.
- The same holds for whatever one instance writes and another reads: rows with new kinds of
  values, pg-boss job payloads, realtime messages. Old and new instances read each other's for
  the length of a rollout.

## Housekeeping

- Old images pile up on the nodes: `docker image prune -a --filter until=720h` now and then.
- Old package versions pile up in the registry: delete those older than any release you would
  roll back to.
