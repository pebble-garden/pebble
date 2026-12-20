# Deploying Pebble

How production is set up, released to, rolled back, backed up and restored, and what to do when
something fails. Everything here is a Compose stack from `deploy/`, run with `docker compose` on
Docker Engine or Podman. No step assumes you have run Patroni or etcd before.

## The design in one page

A VPS is the public entry point. Behind it, every homelab machine runs the **same stack**: the
app, a copy of the database, and the few things that keep both working. The database is
Postgres 17 + PostGIS with one leader, which takes every write, and replicas on the other
machines, which copy it. When the leader's machine fails, another always-on machine takes over
by itself.

| Part | Where | What it is for |
| --- | --- | --- |
| Pangolin | VPS | The only public entry point: TLS, then a tunnel to nginx on a homelab machine whose `/api/ready` passes |
| etcd | the two servers and the VPS | Three voters the machines agree through: who leads the database, and which release is current |
| `web` (nginx) | every homelab machine | Serves the site and the app, and passes `/api` to the API on the same machine |
| `api` | every homelab machine | The API; it reaches the database through `router` |
| `db` (Patroni + Postgres) | every homelab machine | Runs this machine's copy of the database, as leader or as replica, and elects a new leader when the leader's machine fails |
| `router` (HAProxy) | every homelab machine | `router:5432` always leads to the current leader, wherever it is |
| `backup` | every homelab machine | The nightly offsite dump, taken by whichever machine leads that night |
| `keeper` | every homelab machine | Keeps the machine on the current release, one machine at a time, also after it slept; rebuilds a copy of the database that fell too far behind |
| WireGuard | every machine | The private network the machines reach each other on; nothing above is reachable from the internet |

The machines differ only in their `.env`:

| Machine | Votes (`COMPOSE_PROFILES=voter`) | May lead | Typical |
| --- | --- | --- | --- |
| Always-on server | yes | yes | two small servers |
| Machine that sleeps | no | never | desktop PCs |
| VPS | yes (`deploy/voter/`, etcd only) | never: holds no data | the Pangolin VPS |

A request goes browser → Pangolin (TLS) → Newt tunnel → nginx on a homelab machine → the API on
that machine → `router` on that machine → Postgres on the leader's machine.

### Why it is built this way

Each choice below is the one with the fewest parts that does the job; the rejected alternative
is next to it.

- **Reaching the leader: HAProxy on every machine**, which asks each always-on machine's Patroni
  every two seconds whether it leads (`GET /primary`) and passes connections only to the one that
  does. The API's `DATABASE_URL` is always `router:5432`, on every machine. At a switch, HAProxy
  closes the connections to the old leader (`on-marked-down shutdown-sessions`); the API's pool,
  pg-boss and the realtime `LISTEN` connection see the error, reconnect, and land on the new
  leader. For its first seconds after a start, before its checks have found the leader, the
  router refuses connections rather than risk passing one to a replica. *Rejected:* a multi-host `DATABASE_URL` with `target_session_attrs=read-write`, which
  node-postgres does not support; a floating IP (keepalived, vip-manager), which needs one
  layer-2 network and does not cross WireGuard; a pooler such as PgBouncer, which adds a part and,
  in transaction mode, breaks advisory locks and `LISTEN`.
- **Synchronous replication to the other server** (`synchronous_mode: true`). A commit returns
  only once the other always-on server has it on disk, and Patroni promotes only that synchronous
  copy. A switch of leader therefore loses **no acknowledged write**, which is what the currency
  ledger needs. When the other server is down, the leader carries on alone after at most about
  30 seconds rather than stopping (*rejected:* `synchronous_mode_strict`, which would stop all
  writes whenever one of two servers is down). In that state a write is on one disk only, as with
  a single server, and Patroni will not promote a copy that was not synchronous: if the lone
  leader also dies, the cluster waits for it instead of quietly losing data
  ([failures](#failures)). Machines that sleep are never the synchronous copy (`nosync`), so
  their sleep cannot hold up a write. *Rejected:* asynchronous replication, which can lose the
  last moments of acknowledged writes, ledger entries included, at every unplanned switch.
- **Releases are pulled, not pushed.** A release is a key in etcd naming a commit, plus that
  commit's Compose file. Each machine's `keeper` sees that it runs something else, takes an etcd
  lock so machines update one at a time, starts the release, and keeps it only if nginx then
  answers `/api/ready`. A machine that was asleep or off does exactly the same when it wakes,
  and stops serving until it has. Rolling back is releasing an earlier commit: the same
  command. *Rejected:* pushing over SSH to each machine, which stops at the first machine that is
  asleep and needs a second mechanism for that machine when it wakes; a registry watcher such
  as Watchtower, which follows moving tags, updates all machines at once and has no way back.
  etcd is already there for Patroni, and its lock is what makes "one at a time" true.
- **One backup a night, a `pg_dump`, offsite.** Every machine checks hourly whether today's dump
  is offsite; only the leader's machine takes it. *Rejected:* continuous WAL archiving
  (pgBackRest, WAL-G), which gives point-in-time recovery at the cost of another tool, its own
  repository and its own restore procedure. Worth adding only if losing up to a day on losing
  every disk at once is not acceptable.
- **etcd as the vote.** Patroni needs a store the machines agree through. Three voters survive
  any one being down; the VPS is the third because it is always on and holds no data.
  *Rejected:* Patroni's built-in Raft (deprecated), Consul (more to run than etcd), two voters
  (one down stops everything).

## Values the owner supplies

Each ends up in one place.

- [ ] **Which machines are always-on servers** (two, voters, may lead) and which **sleep**
      (no vote, never lead) → `NODE_NAME`, `COMPOSE_PROFILES` and `VOTERS` in each `.env`.
- [ ] **The WireGuard network**: one address per machine, VPS included → `NODE_ADDRESS`, `VOTERS`.
- [ ] **`DB_PASSWORD`**: `openssl rand -hex 32`, once, the same on every machine.
- [ ] **Docker or Podman**, per machine → [Prerequisites](#prerequisites), and `DOCKER_SOCKET`
      with Podman.
- [ ] **Offsite backup target**, Backblaze B2 or Cloudflare R2 → the five `BACKUP_S3_*` values.
- [ ] **Proxy hop count** → `TRUST_PROXY_HOPS`. 2 is expected;
      [measure it](#measuring-trust_proxy_hops) before launch.
- [ ] **How the CI runner reaches a homelab machine over SSH** (same LAN, jump host, WireGuard)
      → `DEPLOY_NODES` and `DEPLOY_SSH_CONFIG`. It needs to reach any one awake machine.
- [ ] **Public hostnames**, one for the public site and one for the signed-in app → `APP_URL`
      (the app's), `CORS_ORIGINS` (the site's), the two Pangolin resources, Google's redirect URI.
- [ ] **Images public or private** in the registry → whether each machine logs in to pull.

## The network

Every machine, the VPS included, is on one WireGuard network, and the stacks publish their ports
only on that address (`NODE_ADDRESS`). Nothing below is reachable from the internet or the LAN.

| Port | Service | Reached by |
| --- | --- | --- |
| 2379 | etcd, clients | Patroni, `router` and `keeper` on every homelab machine; on voters |
| 2380 | etcd, peers | the other two voters; on voters |
| 5432 | Postgres | `router` on every machine (to the leader); replicas copying from the leader |
| 8008 | Patroni REST API | `router` (health checks), `keeper`, other Patroni members |

Recommended: plain WireGuard (`wg-quick`), every machine a peer of every other. Homelab peers
list each other with their LAN endpoints, and the VPS with its public endpoint and
`PersistentKeepalive = 25`, so the tunnel stays open from inside the home NAT and the VPS can
reach them back. The VPS lists the homelab peers without endpoints (it learns them). Open UDP
51820 on the VPS only. Because the two servers reach each other over the LAN, they keep agreeing
(2 of 3 votes) while the home internet connection is down. If the machines are already on a
tailnet, its addresses do the same job; plain WireGuard has no coordination server to depend on.

Passwords and certificates:

- **Postgres** (`pebble`, the superuser the API and the migrations use, and `replicator`) and
  **Patroni's REST API** (`pebble`, for changes; reading is open) all use `DB_PASSWORD`, which
  lives only in each machine's `/srv/pebble/.env` (`chmod 600`). Postgres asks for it with
  SCRAM; the traffic is encrypted by WireGuard, so there is no TLS between machines.
- **etcd** has no password or certificate: etcd can authenticate peers only with TLS
  certificates, which would be a certificate authority to run. WireGuard is what keeps strangers
  out, so **only these machines may be on the WireGuard network**: whoever can write to etcd can
  choose the release every machine runs.
- The registry login, the backup bucket's key and the app's secrets are in the same `.env`.

## Prerequisites

Every command is `docker` or `docker compose`; both engines provide them. Compose must be
2.24 or newer.

**Docker Engine** with the Compose plugin: `sudo systemctl enable --now docker`, and the user
that runs the stack in the `docker` group. Set `"log-driver": "local"` in
`/etc/docker/daemon.json`; the default driver never rotates container logs.

**Podman**, rootless, as the user that runs the stack, with `podman-docker` (the `docker`
command) and `docker-compose` (Podman runs it for `docker compose`). Containers come back
after a reboot only with all three of these:

```sh
systemctl --user enable --now podman.socket      # what Compose and the keeper talk to
systemctl --user enable podman-restart.service   # starts `restart: always` containers at boot
sudo loginctl enable-linger "$USER"              # runs the user's services without a login
```

and `DOCKER_SOCKET=/run/user/<uid>/podman/podman.sock` in the machine's `.env`. Podman keeps
registry logins under `/run`, where a reboot deletes them. If the images are private, log in
with `podman login --authfile ~/.config/containers/auth.json ghcr.io`.

On either engine, reboot each machine once before launch and check that `docker ps` shows its
containers again without anyone logging in. Keep clocks synchronised everywhere (NTP): sessions,
S3 signatures and the keeper's wake detection depend on them.

The `keeper` drives the engine through its socket, which is root on that machine for whoever
controls the keeper's image: the image comes from your own registry, by a tag CI wrote.

## First-time setup

In this order. Every variable is listed [below](#production-variables).

### 1. WireGuard

Set it up as [above](#the-network) and check that each machine can ping every other one's
WireGuard address. Firewall ports 2379, 2380, 5432 and 8008 to the WireGuard interface.

### 2. The VPS's vote

```sh
git clone https://github.com/pebble-garden/pebble.git && cd pebble/deploy/voter
cp .env.example .env    # NODE_NAME=vps, its WireGuard address, VOTERS
docker compose up -d
```

`VOTERS` names the three voters, e.g.
`srv1=http://10.77.0.11:2380,srv2=http://10.77.0.12:2380,vps=http://10.77.0.1:2380`, and must be
the same everywhere. etcd waits until a second voter is up before it answers.

### 3. GitHub

- Create the environment **`production`** with the variables and secret in the
  [table below](#github). Required reviewers on it turn every release into an approval.
- Make the deploy key: `ssh-keygen -t ed25519 -N '' -f pebble-deploy`. The private half is the
  secret `DEPLOY_SSH_KEY`; the public half goes into `~/.ssh/authorized_keys` of the user that
  runs the stack on every homelab machine.
- `DEPLOY_SSH_KNOWN_HOSTS` is the output of `ssh-keyscan -t ed25519 <machine> …`, run from where
  the runner will connect and compared with `/etc/ssh/ssh_host_ed25519_key.pub` on each machine.
- `DEPLOY_SSH_CONFIG` holds whatever `ssh` needs to reach the machines by the names in
  `DEPLOY_NODES`. With a jump host, the key must be authorised there and its host key listed too:

  ```
  Host srv1
    HostName 192.168.1.21
  Host srv2
    HostName 192.168.1.22
  Host srv*
    User pebble
    ProxyJump pebble@vps.example.org
  ```

- Set the repository variable `DEPLOY_ENABLED` to `true` and merge to `main` once, or run CI's
  release by hand: it publishes `pebble-api`, `pebble-web` and `pebble-node` and records the first
  release. Make the packages public, or give every machine a token with `read:packages` and
  `docker login ghcr.io`.

### 4. The first server

```sh
sudo install -d -o "$USER" -m 700 /srv/pebble && cd /srv/pebble
# put deploy/node/.env.example here as .env, fill it in, chmod 600
```

The machine needs a release's Compose file to start from. Print the current one from a checkout
of that commit, and copy it to `/srv/pebble/compose.yaml`:

```sh
git checkout <sha> && IMAGE_REPOSITORY=ghcr.io/pebble-garden deploy/release.sh --print <sha> > compose.yaml
```

Then `docker compose up -d`. Patroni finds an empty cluster in etcd, creates the database with
the `pebble` role, and leads. The API applies the migrations (they create PostGIS; pg-boss
creates its own schema). If no release is recorded yet, record this one from the machine:
`docker compose exec -T keeper keeper release <sha> < compose.yaml`.

### 5. Every other machine

The same steps, with its own `NODE_NAME`, `NODE_ADDRESS` and `COMPOSE_PROFILES` (`voter` on the
second server, empty on a machine that sleeps). Its Patroni finds a leader, copies its data and
follows it; `docker compose exec db patronictl -c /tmp/patroni.yml list` shows it as `streaming`.
If its Compose file was from an older release, its keeper brings it to the current one.

Install the Pangolin site connector (Newt) on each machine with host networking, so it reaches
nginx on `127.0.0.1:8080` (the public site) and `127.0.0.1:8081` (the signed-in app).

### 6. Pangolin resources

nginx serves two sites, so there are two HTTPS resources: the public site's hostname goes to
port 8080 and the signed-in app's hostname to port 8081. Both proxy `/api` to the same API. On
each of them:

- **Authentication off** (no SSO, password or PIN on the resource). The app signs users in
  itself, and neither the API nor the mobile app can pass Pangolin's login page.
- **One target per homelab machine**: its site, `http`, `127.0.0.1`, port 8080 or 8081.
- **Health check on every target**: `GET /api/ready`, expect 200, every 5 seconds, timeout 3
  seconds. It passes only when nginx, the API behind it and the database's leader all answer
  through that machine. So a machine whose API cannot reach the leader, a machine that is
  updating, asleep or catching up after a sleep, gets no traffic, and every other machine does.
  `/api/health` is the API's liveness only (the process serves); the stack uses it to restart a
  hung API, never to route.
- **Sticky sessions on**. During a release the machines serve different builds, and a page must
  load its scripts from the machine that served the page.
- **WebSocket** needs no setting. `/api/realtime` is upgraded by Pangolin and by nginx.

| Hop | `X-Forwarded-For` | `X-Forwarded-Proto`, `Host` |
| --- | --- | --- |
| Pangolin (Traefik) | replaces what the client sent with the client's address | sets `https`, keeps the public hostname |
| Newt tunnel | untouched | untouched |
| nginx (`web`) | appends the address the request reached it from | passes both on |
| API | takes the entry `TRUST_PROXY_HOPS` from the right as the client | does not read them |

The first row is Traefik's default and has not been checked against a running Pangolin. The
measurement below settles it.

### 7. Checks before launch

1. [Measure `TRUST_PROXY_HOPS`](#measuring-trust_proxy_hops).
2. Sign up in the app with a real address: the confirmation mail must arrive, and its link must
   open the app's hostname.
3. In the browser's network tab, `/api/realtime` must show status 101.
4. On the leader's machine: `docker compose exec backup backup now`, then `backup list`.
5. Run the [failure drills](#check-it-on-the-real-machines) that matter most: switch the leader,
   suspend a desktop for an hour, pull the home internet cable.

### Measuring `TRUST_PROXY_HOPS`

The API rate-limits by client address and takes that address from `X-Forwarded-For`. Too low a
count and every user shares one address; too high and anyone can pick their own. In production
the API refuses to start without it.

1. From a connection whose public address you know, open `https://<app hostname>/api/health`.
2. On the machine that answered: `cd /srv/pebble && docker compose logs --tail 20 web`. nginx
   logs the header exactly as the API receives it:

   ```
   2026-12-18T00:47:16+00:00 GET /api/health 200 15 0.001 forwarded="203.0.113.7, 172.18.0.1"
   ```

3. Count from the right until you reach your address. Here it is second, so `TRUST_PROXY_HOPS=2`.
   (The last entry is what nginx saw the tunnel as, usually the container network's gateway.)
4. Repeat with a forged header: `curl -H 'X-Forwarded-For: 198.51.100.99' https://<app hostname>/api/health`.
   Your address must still be at the same place from the right. If the forged one took it, the
   proxy in front passes client headers through: fix that, do not lower the count.

Set the value in every machine's `.env` and run `docker compose up -d api` there, one machine at
a time. Measure again after any change in front of nginx, such as putting Cloudflare before
Pangolin.

## Production variables

### Homelab machine: `/srv/pebble/.env` (from `deploy/node/.env.example`)

Only the first three rows differ between machines.

| Variable | Value comes from |
| --- | --- |
| `NODE_NAME` | The machine's name in the cluster, e.g. `srv1`; never reused for another machine |
| `NODE_ADDRESS` | Its WireGuard address |
| `COMPOSE_PROFILES` | `voter` on the two always-on servers; empty on a machine that sleeps |
| `DOCKER_SOCKET` | Podman only: `/run/user/<uid>/podman/podman.sock` |
| `WEB_LISTEN`, `APP_LISTEN` | Where the site connector reaches nginx for the public site and for the signed-in app; `127.0.0.1:8080` and `127.0.0.1:8081` with Newt on the machine |
| `VOTERS` | The three voters, `<name>=http://<WireGuard address>:2380`, comma-separated |
| `DB_PASSWORD` | `openssl rand -hex 32`, once, before the first start; letters and digits only |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION` | B2: `https://s3.<region>.backblazeb2.com` and that region. R2: `https://<account id>.r2.cloudflarestorage.com` and `auto` |
| `BACKUP_S3_BUCKET` | A private bucket made for this. On B2, set its lifecycle to "keep only the last version", or deleted files are kept and billed |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | A key limited to that bucket: read, write, delete |
| `BACKUP_RETENTION_DAYS` | 30 unless decided otherwise |
| `BACKUP_HEARTBEAT_URL` | Optional: the ping URL of a dead-man's-switch monitor |
| `APP_URL` | The signed-in app's public origin, `https://<app hostname>`. The API is under it at `/api` |
| `CORS_ORIGINS` | The public site's origin, `https://<public site hostname>`, followed by the Android app's two origins from the example |
| `TRUST_PROXY_HOPS` | [Measured](#measuring-trust_proxy_hops) |
| `AUTH_SECRET` | `openssl rand -base64 48`, once; changing it signs everyone out |
| `SMTP_URL` | Resend API key: `smtps://resend:<key>@smtp.resend.com:465`. With `smtp://` on port 465 no mail is sent. Required in production |
| `MAIL_FROM` | An address on the domain verified with Resend |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client of type "Web application", redirect URI `<APP_URL>/api/auth/callback/google`. Empty: no Google sign-in |
| `FCM_SERVICE_ACCOUNT_JSON` | The key file of a service account of the Firebase project whose `google-services.json` the Android app is built with (Firebase console, Project settings, Service accounts, "Generate new private key"). The whole file on one line, in single quotes: `FCM_SERVICE_ACCOUNT_JSON='{"type":"service_account",…}'`. A value that is not such a file stops the API at start. Empty: phones still register, and no push notification is sent |
| `PHOTON_URL` | Optional: the base URL of a [Photon](https://github.com/komoot/photon) geocoder, which the area picker's place search asks. Unset: the public `https://photon.komoot.io`, free under a fair-use policy and without a guarantee. The machines call it over HTTPS |
| `DASHBOARD_ADMIN_USER_IDS` | The `users.id` of each person who may see everyone's activity on `/dashboard`, separated by commas. Empty: nobody |

The API's `DATABASE_URL` is not in `.env`: Compose writes it from `DB_PASSWORD`, always to
`router:5432`.

### The VPS: `deploy/voter/.env`

| Variable | Value comes from |
| --- | --- |
| `NODE_NAME` | `vps`, as in `VOTERS` |
| `NODE_ADDRESS` | Its WireGuard address |
| `VOTERS` | As on the homelab machines |

### GitHub

| Name | Kind | Value comes from |
| --- | --- | --- |
| `DEPLOY_ENABLED` | repository variable | `true` once everything above is in place. While it is unset, a merge to `main` runs the checks and neither publishes nor releases |
| `DEPLOY_NODES` | variable of `production` | SSH destinations of homelab machines, separated by spaces or newlines. The release is recorded through the first that answers, so list the always-on servers first |
| `DEPLOY_SSH_KEY` | secret of `production` | Private half of the deploy key |
| `DEPLOY_SSH_KNOWN_HOSTS` | variable of `production` | `ssh-keyscan` of the machines, and of the jump host if there is one |
| `DEPLOY_SSH_CONFIG` | variable of `production`, optional | `ssh_config` lines: addresses, users, ports, a jump host |
| `VITE_MAP_STYLE_URL` | repository variable, optional | The MapLibre style of the area picker's map. Unset: OpenFreeMap's `https://tiles.openfreemap.org/styles/liberty`. Browsers fetch the style and its tiles themselves |

`VITE_*` values are compiled into the web image when CI builds it. They are not read on the
machines, and changing one takes a new release.

## Release and roll back

With `DEPLOY_ENABLED` set to `true`, a merge to `main` releases. CI
(`.github/workflows/ci.yml`) runs the checks and pushes three images:

| Image | Tag | Restarts on release |
| --- | --- | --- |
| `pebble-api`, `pebble-web` | the commit | every release |
| `pebble-node` (`db`, `router`, `backup`, `keeper`) | the git tree id of `deploy/node/image` | only when that directory changed |

Then `deploy.yml` runs `deploy/release.sh <sha>` from a checkout of that commit. It writes the
images into `deploy/node/compose.yaml`, hands the result over SSH to the keeper of the first
machine in `DEPLOY_NODES` that answers, which records it in etcd, and waits until every awake
machine runs it. From there the machines do the work:

1. Each machine's keeper checks every 5 seconds. One that does not run the current release takes
   the etcd lock `pebble-update`, so only one machine updates at a time.
2. It pulls the images, writes the release's Compose file as `/srv/pebble/compose.yaml`
   (keeping the old one as `compose.yaml.previous`), starts it, and waits until nginx answers
   `/api/ready`. Pangolin's health checks take the machine out of rotation while it does.
3. **Ready**: it reports, releases the lock, and the next machine goes.
   **Not ready within three minutes, or its API exited three times**: it prints the API's log,
   goes back to the previous Compose file and serves again. If no other machine runs the new
   release, the release is **taken back**: etcd's current release returns to the previous one
   and no other machine touches it. One bad release therefore costs one machine a few minutes.
   If another machine does run it, the trouble is this machine's own: it retries in 10 minutes.
4. When the release changes the database image, the leader's machine goes last, and first hands
   the leader's role to the synchronous copy (one switch, a few seconds of paused writes).
5. A machine that was asleep or off notices on waking (its clock jumped, or it just booted).
   If it runs an older release it **stops serving** (`api` and `web`), takes its turn and serves
   again only on the current release.

`deploy/release.sh` ends with each machine's release (`keeper status`), or fails with "taken
back". Machines that are asleep are listed as such and update when they wake.

**Roll back** by releasing an earlier commit, the same way:

```sh
gh workflow run deploy.yml -f sha=<full sha>
```

`docker compose exec keeper keeper status` on any machine shows the current and previous
release and what each machine runs. Only commits whose CI run published images can be released.
Images already on a machine are not pulled again, so going back to the previous release works
with the registry unreachable. A rollback does not undo migrations; the earlier release has to
work with the newer schema, which the [migration rules](#migrations-during-a-rolling-release)
guarantee for one release back.

The same from a laptop that reaches the machines over SSH, in a checkout of the commit:

```sh
IMAGE_REPOSITORY=ghcr.io/pebble-garden DEPLOY_NODES="srv1 srv2" deploy/release.sh <full sha>
```

To change a machine's `.env`, edit it and run `docker compose up -d` in `/srv/pebble`. A change
that restarts `db` on the leader's machine costs a switch; [hand the role on first](#switch-the-leader-by-hand).

## Adding, removing and replacing machines

### Add a homelab machine

Set it up as in [step 5](#5-every-other-machine), then add its Pangolin targets once `docker ps`
shows `web` healthy and `/api/ready` answers. For a third always-on server that should vote,
see [change the voters](#change-the-voters) first: three voters on homelab machines plus the VPS
make four, and four voters survive no more failures than three.

### Retire a machine

Take its Pangolin targets away, then on the machine `docker compose down --volumes`. Patroni
forgets it after a few seconds, and the leader drops its replication slot after 30 minutes. If it
was a voter, [change the voters](#change-the-voters).

### Replace a machine that died with its disk

Take its Pangolin targets away. Set up the new machine as in [step 5](#5-every-other-machine),
under a new `NODE_NAME` or the old one: either way it copies the leader's data. If the dead
machine was a voter, first remove its etcd member (below), then add the new one.

### Change the voters

etcd keeps its own list of members; `VOTERS` is read only on a member's first start. On a
machine with a running etcd:

```sh
docker compose exec etcd etcdctl member list
docker compose exec etcd etcdctl member remove <id of the machine that goes>
docker compose exec etcd etcdctl member add <new name> --peer-urls=http://<new address>:2380
```

Then update `VOTERS` in every machine's `.env` (homelab and VPS), and on the new voter start
etcd once with `ETCD_INITIAL_CLUSTER_STATE=existing` in its `.env`
(`docker compose up -d`). Finally `docker compose up -d` on every other machine, one at a time,
so `router`, `db` and `keeper` use the new list. Replace one voter at a time and check
`etcdctl endpoint health --cluster` between steps; two missing voters stop the database.

### Switch the leader by hand

Before maintenance on the leader's machine:

```sh
docker compose exec db patronictl -c /tmp/patroni.yml list                 # who leads, who streams
docker compose exec db patronictl -c /tmp/patroni.yml switchover --force   # to the synchronous copy
```

## Backups and restore

The `backup` service runs on every machine. Each hour it checks whether a backup has completed
offsite since 09:00 UTC; if not, the machine whose Postgres leads takes one, and the others
wait. So there is exactly one backup a night, from wherever the leader is. `docker ps` shows
`backup` healthy on every machine while today's backup is offsite.

| Offsite path | Content | Kept |
| --- | --- | --- |
| `db/pebble-<time>.dump` | `pg_dump` archive of the whole database, read back before upload | `BACKUP_RETENTION_DAYS` |
| `completed` | time of the last backup that got through every step | overwritten |

Replication is not a backup: it copies a mistaken `delete` to every machine as faithfully as an
insert. Losing every disk at once loses what was written since the last backup, up to a day.
The dumps hold email addresses, password hashes and photos and are not encrypted by this job, so
the bucket must be private; both providers encrypt at rest.

```sh
cd /srv/pebble
docker compose exec backup backup now          # take one now, from any machine
docker compose exec backup backup list         # the dumps offsite
docker compose logs --tail 50 backup
```

### Restore the database

Into the running cluster, or into a fresh one set up as in
[first-time setup](#first-time-setup) with the same backup settings (a fresh cluster backs up
nothing while it has no tables).

1. Stop the API on every machine: `docker compose stop api`. The restore refuses to run while
   anything is connected to the database. A keeper leaves a stopped API alone while its machine
   runs the current release, except right after the keeper itself (re)started.
2. On any machine: `docker compose exec backup backup restore-db`, or with a name from
   `backup list` for an older dump. The dump is loaded into a new database on the leader, which
   then takes the name `pebble`; the one it replaces is kept as `pebble_replaced_<time>`.
   Replicas copy it like any other write.
3. Start the API on every machine: `docker compose up -d api`. It applies any migration newer
   than the dump.
4. When the app has been checked, drop the kept database on the leader:
   `docker compose exec db psql -U pebble -d postgres -c 'drop database pebble_replaced_<time>'`.

Run a restore into a scratch cluster after launch and after every Postgres upgrade; the
rehearsal's last drill does exactly that. A backup that has never been restored is a guess.

## Updating Postgres, Patroni, PostGIS and etcd

**Postgres minor version, PostGIS, Patroni, HAProxy**: change the base image or the packages in
`deploy/node/image/Dockerfile` and merge. The node image's tag changes, so the release rolls it
over the machines like any other: replicas first, the leader last after handing its role to the
synchronous copy. Cost: one switch, during which writes pause and `/api/ready` fails on every
machine for a few seconds (6 s in the rehearsal). Read Patroni's release notes for changed
settings first.

**etcd**: change the image tag in `deploy/node/compose.yaml` and `deploy/voter/compose.yaml`
together. The release updates the two servers' members one at a time; then on the VPS
`git pull && docker compose up -d`. Move one minor version at a time (3.6 to 3.7), as etcd
requires, and check `etcdctl endpoint health --cluster` afterwards.

**Postgres major version** (17 to 18): not a rolling update. Replicas cannot follow a leader of
another major version, and Patroni does not run `pg_upgrade` across a cluster. The simplest
honest procedure is a planned outage of a few minutes, through the backup:

1. Build and publish a node image on the new major version (base image, PostGIS package and the
   version in `data_dir` in `db.sh`); do not release it yet.
2. Stop the API everywhere, take `backup now`, and stop `db` everywhere.
3. Remove the cluster's record from etcd
   (`docker compose exec keeper etcdctl del --prefix /service/pebble/`) and each machine's
   `pebble-node_data` volume.
4. Release the new image. The first server to start creates a new cluster; the others copy it.
5. [Restore](#restore-the-database) the dump and start the API.

Rehearse it first: the rehearsal's restore drill is most of it.

## Failures

What the app does in each case, and what a person has to do.

| Failure | What happens | What to do |
| --- | --- | --- |
| A machine that sleeps goes to sleep | Pangolin's checks fail on it, it gets no traffic. Writes go on: it is never the synchronous copy. The leader keeps WAL for it (at most 4 GB, for 30 minutes after it vanished, plus 1 GB always) | Nothing |
| It wakes | If it runs an older release, it stops serving and updates first. Its database catches up by streaming; if the leader no longer has the WAL it needs, the keeper copies the leader's data afresh after 2 minutes. It serves again when `/api/ready` passes | Nothing |
| The leader's machine dies | Writes fail for about 30 s, until Patroni promotes the other server (the synchronous copy). No acknowledged write is lost. Each API reconnects through its router by itself | Nothing; see the line below when it comes back |
| The old leader returns | It rewinds or recopies its data and follows the new leader | Nothing |
| The replica server dies or drops off the network | Writes pause until the leader lets go of its synchronous copy (`wal_sender_timeout`, 15 s; 17 s in the rehearsal), then go on with the leader alone | Nothing; until it returns, writes are on one disk only |
| The lone leader also dies while the other server is down | Writes stop. Patroni will not promote a copy that was not synchronous, which could lack acknowledged writes | Bring back the leader's machine. If it is gone for good, decide to accept the loss: `patronictl -c /tmp/patroni.yml failover --candidate <name> --force` on the remaining server |
| One voter down (any) | Nothing | Repair it when convenient |
| The VPS down | The site is unreachable (Pangolin is down); the database carries on with 2 of 3 votes | Restore the VPS |
| The home internet connection down | The site is unreachable from outside. Inside, the two servers agree over the LAN and carry on | Nothing |
| Two voters down | etcd loses its majority; within about 30 s the leader stops taking writes and `/api/ready` fails everywhere: the app is down. Nothing is lost. It recovers by itself within seconds of one voter returning | Bring back a voter |
| A release does not become ready | The first machine tries it for up to three minutes (a release whose API exits at once fails in seconds), goes back to its previous release, and the release is taken back. `release.sh` (and CI) fails with "taken back" | Fix forward with a new commit |
| A release works on some machines but not one | That machine goes back to the previous release and retries every 10 minutes | Look at that machine (`docker compose logs api`, disk, memory) |
| The registry is unreachable during a release | The machine stays on its release and retries a minute later | Nothing |
| etcd's data lost on one voter | That member cannot start | [Change the voters](#change-the-voters): remove it and add it back |
| Every disk lost | The app is down | Set the cluster up anew and [restore](#restore-the-database) the latest backup: up to a day of writes lost |
| A backup fails | `backup` turns unhealthy, the heartbeat stops; the leader retries hourly | `docker compose logs backup` on the leader's machine |

## Check it on the real machines

`deploy/rehearsal/rehearse.sh` runs all of the above on one computer (see the script's header;
about nine minutes and 1.1 GB once the images are built). What it cannot show, check once on
the real machines:

- **A real suspend.** Suspend a desktop for an hour while someone uses the app, wake it, and
  watch `docker compose logs -f keeper`: it must say it was away, stop serving if behind, and
  serve again. Pangolin must show the target down while it sleeps.
- **WireGuard and the home connection.** Unplug the home router's uplink for a few minutes:
  `patronictl list` on a server must keep showing a leader, and writes from inside the LAN work.
- **Pangolin.** Stop `api` on one machine: Pangolin must take that target out within seconds
  and keep serving from the others.
- **The SSH path.** `gh workflow run deploy.yml -f sha=<current sha>` must finish with every
  machine on that release.
- **A leader switch under real use.** `patronictl switchover --force` while signed in, with the
  app open: the page keeps working, and live updates resume.

## Migrations during a rolling release

While a release rolls, the new API has already migrated the database and the old API is still
serving from it. After a failed release or a rollback that lasts until someone acts. So:

**Every migration must leave the previous release working.**

- Add freely: tables, indexes, nullable columns, columns with a default.
- Do not, in the release that stops using something, also remove it. Dropping or renaming a
  column or table, adding `NOT NULL` to a column the previous release does not fill, or
  narrowing a type or constraint takes two releases: the first stops depending on the old
  shape, the second changes it.
- Keep a migration under a minute. It runs in a transaction while the API starts, and a machine
  that is not ready a few minutes after starting goes back to its previous release. Move or
  backfill large amounts of data from a job, in batches.
- The same holds for whatever one instance writes and another reads: rows with new kinds of
  values, pg-boss job payloads, realtime messages. Old and new instances read each other's for
  the length of a release, and a machine that slept for a week runs its old release until it
  has updated.

## Housekeeping

- Old images pile up on the machines: `docker image prune -a --filter until=720h` now and then.
- Old package versions pile up in the registry: delete those older than any release you would
  roll back to.
