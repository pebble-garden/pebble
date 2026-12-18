# Pebble architecture and motivations

What we are building on the `rebuild` branch and why. The step-by-step plan and its
status live in [REBUILD.md](REBUILD.md); the old backend's behavior is in
[contract/](contract/README.md); product UI is in [DESIGN.md](DESIGN.md).

## Why we are rebuilding

Pebble was built fast as a CSE 416 class project, on school-funded GCP and a
school-owned Supabase org. Three things made that untenable:

- **We don't own the infrastructure.** GCP billing lapsed on 2026-12-07 and the
  production API has returned 503 since.
- **We don't understand the backend.** Its logic is spread across Express, Supabase SQL
  functions, edge functions, pg_cron and Vault.
- **The repo is cluttered.** It carries class and demo leftovers, dead prototypes, half a dozen
  env files and a local setup that needs three terminals.

## Goals

1. A stack we own and can afford: no Supabase, no school GCP project.
2. A backend we wrote and can read, in one language.
3. One way to run it locally, in CI and in production.
4. A repo where everything has a reason to be there. Every step deletes what it replaces.
5. Existing users keep their accounts, data and photos.

Not goals: redesigning the UI (it stays), or keeping the old API shape (the frontend's
API clients are rewritten to a cleaner one).

## The system

```
phone / browser
      │
  Pangolin (VPS)                 public entry point
      │
  web  (nginx)                   serves the React app, proxies /api
      │
  api  (Node 22, Hono, Drizzle)  routes, auth, realtime WebSocket, jobs
      │
      ├── Postgres 17 + PostGIS  data, photos, job queue, rate limits, change notifications
      └── SMTP                   mail
```

In production every homelab machine runs `web`, `api` and a copy of the database. Patroni
keeps one copy the writer and moves that role to another machine when the writer's machine
fails; the machines agree on it through etcd, with three voters: the two always-on servers and
the VPS. Writes are copied to the other always-on server before they are acknowledged, so a
switch loses none. Each API reaches the writer through HAProxy on its own machine, and Pangolin
sends traffic only to machines whose `/api/ready` passes. A keeper on each machine pulls the
current release from etcd, one machine at a time, also after the machine slept. Machines that
sleep keep a copy but never write. See [DEPLOY.md](DEPLOY.md).

Browsers keep their session in an HttpOnly cookie on the app's own origin. The Android app is
the same React app in a Capacitor shell: it calls the API from another origin, allowed by name,
with a bearer token it keeps in the WebView's storage.

Live updates are best effort. The API hears about changes on one database connection of its
own. When that connection is lost (the database restarted, or the writer's role moved) it opens
a new one and tells every open app to read again, and an app reads again whenever its socket
opens. The events are defined in `shared/realtime.ts`.

Repo layout: `frontend/` (React app and the Capacitor Android project), `backend/`
(the API), `shared/` (zod schemas both sides import).

## Decisions and their reasons

| Decision | Why |
| --- | --- |
| **One `compose.yaml` for dev, CI and deploy, done first** | Local dev was the most confusing part, and there has been no deploy path since Cloud Run went away. Doing it first means every feature is ported into an environment that already works. |
| **Better Auth** instead of Supabase Auth or our own | Auth is the place where owning less code is clearly worth it: it is widely used, and 2FA or passkeys become plugins. It accepts a custom password check, so migrated bcrypt hashes keep working. Switching before any feature depends on auth is the cheapest it will ever be. |
| **Photos in Postgres**, not an object store | A processed photo is at most 256 KiB and a person has at most four, so the data is small. A photo and its row change in one transaction, and there is one thing to run, replicate and back up. This reverses the earlier choice of Garage. The cost is that backups carry the photos and reading a photo uses a database connection. |
| **The same stack on every homelab machine, with Postgres under Patroni and etcd** | The app keeps running when any one machine fails: Patroni moves the writer's role, and the machines agree on it through etcd, which needs three voters that are always on. It stays real single-writer Postgres, which PostGIS, pg-boss, advisory locks and `LISTEN/NOTIFY` require. The cost is Patroni and etcd to run and understand. |
| **Capacitor stays as the mobile shell** (PEB-35) | It keeps one React UI for the web and for Android; Expo would have meant rewriting it. The cost is that mobile Google sign-in has to be built with Custom Tabs and a deep-link return. |
| **Business logic in TypeScript**, not SQL functions | One place to read, test and debug. Concurrency rules become explicit transactions and locks in the service layer. |
| **Drizzle ORM, with its schema as the single source of truth** | All code here is AI-written. One schema that generates both the types and the migrations cannot drift, unlike hand-kept types next to hand-written SQL. CI fails when the two are out of sync. |
| **Postgres also runs jobs (pg-boss), rate limits and realtime (`LISTEN/NOTIFY`)** | No extra service to operate. The old backend kept rate limits and caches in each server's memory, so they broke with more than one instance. |
| **nginx serves the app and proxies `/api`** | One origin for browsers, so no CORS there. Only the Android app calls from another origin. |
| **Port each domain's server routes and frontend client together**, test-first against the contract | The app works end to end after every step, rather than everything being integrated at the end. |
| **Follow the contract except where it records a bug** | Users should not notice the switch, but we do not copy known bugs. Each deliberate change is listed in REBUILD.md. |

## What changes for users

- **Fixed rather than ported:** unblocking someone leaves a stale connection that blocks
  new requests; a blocked user can delete the shared connection; deleting an account
  deletes the reports it filed; mutual Friends requests fail instead of connecting;
  distance is computed three different ways (PostGIS becomes the only one).
- **Dropped:** Active Friends, the event-group queue, dining and Ticketmaster ingestion,
  `dating_matches`, routes nothing calls, and interest embeddings (only dropped features
  read them, and saving interests called the embedding model inside the database
  transaction).

## Still open

- **iOS:** finish it or drop it. Only the Android project exists.
- **Hosting values** (PEB-34): Docker or Podman, the offsite backup target, and the trusted
  proxy hop count. [REBUILD.md](REBUILD.md) lists the details.
