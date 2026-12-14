# Backend rebuild

The `rebuild` branch replaces the Express + Supabase backend with a self-hosted
TypeScript + Postgres backend, keeps the React frontend's UI, and migrates production
users and data at cutover. The old backend's behavior is recorded in
[contract/](contract/README.md); the old code stays readable on `main`.

## Decisions (2026-12-13)

| Topic | Decision |
| --- | --- |
| Supabase | Removed entirely: Auth, Realtime, PostgREST, edge functions, pg_cron, Vault. |
| API shape | Clean, uniform API. The frontend's API clients are rewritten to match; UI stays. |
| Compatibility | Behavior follows the contract docs **except** where they record a bug; each deliberate change is listed under *Behavior changes* below. |
| Dropped | Unused routes (legacy queue, `POST /api/connections/:id`, `/api/dining`, listing-compatibility, always-503 conversation routes, unused search-location routes), Active Friends, the event-group queue, Ticketmaster and dining ingestion, `dating_matches`. |
| Auth at launch | Email/password (sign-up, confirmation, sign-in, reset, email change, re-auth code) **and** Google on web and Android (Custom Tabs + deep-link return). |
| Data | Production users and data are migrated: bcrypt hashes, Google identities, ids, garden ledger, photos byte-for-byte, location proofs, block quarantine. |
| Hosting | Undecided. Build and test locally against Docker Postgres; choose before cutover. |

## Stack

- **Runtime:** Node 22, TypeScript, pnpm.
- **HTTP:** Hono on `@hono/node-server`, zod validation with the schemas in `shared/`.
- **Database:** Postgres 17 + PostGIS. Kysely for typed queries; SQL migrations in
  `server/migrations/`. Business logic lives in TypeScript services, not SQL functions.
  Concurrency rules from the contract (per-pair and per-actor serialization, leases)
  use explicit transactions, row locks and advisory locks in the service layer.
- **Auth:** first-party. Short-lived JWT access tokens (`jose`), rotating opaque refresh
  tokens stored hashed, argon2id for new passwords, bcrypt verification + rehash for
  migrated ones. Google OAuth authorization code + PKCE. Mail via SMTP (nodemailer).
- **Realtime:** WebSocket at `/api/realtime`, authenticated with the access token,
  fed by Postgres `LISTEN/NOTIFY` after commit. Same `changed` / `typing` semantics.
- **Jobs:** pg-boss (Postgres-backed queue and cron) for push dispatch, SB Engaged
  ingestion, interest embeddings (async, out of the request transaction), map-location
  purge.
- **Photos:** stored in Postgres behind a storage interface, so object storage can be
  swapped in when hosting is chosen.

## API conventions

- JSON everywhere. Errors: `{ "error": { "code": "snake_case_code", "message": "…", "details"?: … } }`
  with standard statuses (400 validation, 401 unauthenticated, 403 forbidden,
  404 not found, 409 conflict / stale revision, 429 rate limited, 503 unavailable).
- Optimistic concurrency via a `revision` field on writable resources; a stale
  revision returns 409 `revision_conflict`.
- Idempotent creates accept a client `requestId`.
- Rate limits are stored in Postgres, so they hold across instances.

## Layout

```
server/            new backend (src/, migrations/, test/)
shared/            zod contracts shared by server and frontend
src/               frontend (UI kept; API clients rewritten)
docs/contract/     behavior of the old backend (reference)
```

## Phases

1. Clean up dead files. **Done** (`f8896c5`).
2. Record the old backend's contract. **Done** (`0f82d27`).
3. Remove the old backend; scaffold `server/` with database, auth, realtime and jobs. **Done.**
4. Port domains: account/profile/photos/settings, garden, usage, safety, search
   locations, friends discovery, dating, connections + messaging, events + picks, push,
   SB Engaged ingestion.
5. Rewrite the frontend's API, auth and realtime clients; remove `@supabase/supabase-js`.
6. Data migration from production (needs a read-only dump of the **live** schema first;
   production was installed from the legacy bigint bundle, not only from migrations).
7. Choose hosting, deploy, cut over.

## Behavior changes from the old backend

Each entry names the contract section it changes.

- **Auth** (platform-auth §2): email links point at app pages (`/auth/confirm`, `/auth/reset`,
  `/auth/email-change`) that POST the token to the API, instead of Supabase hash/code/token_hash
  grants. Google sign-in returns a single-use exchange code to the app (web URL or
  `garden.pebble.android://` deep link), never tokens in URLs. Access tokens last 15 minutes
  (was 60). A Google sign-in that matches an unconfirmed email/password account removes that
  account's unverified password before linking.
- **Auth rate limits** are per client IP behind a configurable number of trusted proxy hops,
  stored in Postgres (was one in-memory bucket keyed by the proxy address).
