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
      ├── Postgres 17 + PostGIS  data, job queue, rate limits, change notifications
      ├── Garage                 photos (S3-compatible)
      └── SMTP                   mail
```

Repo layout: `frontend/` (React app and the Capacitor Android project), `backend/`
(the API), `shared/` (zod schemas both sides import).

## Decisions and their reasons

| Decision | Why |
| --- | --- |
| **One `compose.yaml` for dev, CI and deploy, done first** | Local dev was the most confusing part, and there has been no deploy path since Cloud Run went away. Doing it first means every feature is ported into an environment that already works. |
| **Better Auth** instead of Supabase Auth or our own | Auth is the place where owning less code is clearly worth it: it is widely used, and 2FA or passkeys become plugins. It accepts a custom password check, so migrated bcrypt hashes keep working. Switching before any feature depends on auth is the cheapest it will ever be. |
| **Garage for photos**, not Postgres | It is built for self-hosting across several machines, which matches the homelab. Photos stay out of the database and its backups, and S3 compatibility lets us move to R2 later. The cost is one more service to run and back up. |
| **Business logic in TypeScript**, not SQL functions | One place to read, test and debug. Concurrency rules become explicit transactions and locks in the service layer. |
| **Drizzle ORM, with its schema as the single source of truth** | All code here is AI-written. One schema that generates both the types and the migrations cannot drift, unlike hand-kept types next to hand-written SQL. CI fails when the two are out of sync. |
| **Postgres also runs jobs (pg-boss), rate limits and realtime (`LISTEN/NOTIFY`)** | No extra service to operate. The old backend kept rate limits and caches in each server's memory, so they broke with more than one instance. |
| **nginx serves the app and proxies `/api`** | One origin, so no CORS. |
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

- **Mobile shell: Capacitor or Expo** (PEB-35), decided with both teammates. Capacitor
  keeps the UI but Google sign-in inside its WebView is probably broken; Expo gives native
  sign-in at the cost of rewriting the UI. It gates only mobile Google sign-in and push.
- **Hosting** (PEB-34, PEB-41): every homelab machine is to run the same stack, with the
  database replicated between them by consensus. Still to choose: the database setup that
  provides it, how a machine that was off catches up before it serves traffic, whether
  photos stay in Garage, Docker or Podman, the offsite backup target, and the trusted proxy
  hop count. [REBUILD.md](REBUILD.md) lists the details.
