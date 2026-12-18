# Backend rebuild

The `rebuild` branch replaces the Express + Supabase backend with a self-hosted
TypeScript + Postgres backend, keeps the React frontend's UI, and migrates production
users and data at cutover. The old backend's behavior is recorded in
[contract/](contract/README.md); the old code stays readable on `main`.

Tracked in Jira as the **Clean Slop** epic (PEB-33). This file is the plan of record:
when it and a ticket disagree, fix whichever is wrong in the same change.

**Priority:** clean up the repository. Every step deletes what it replaces, and no new
work goes on top of clutter.

## Decisions (updated 2026-12-17)

| Topic | Decision |
| --- | --- |
| Supabase | Removed entirely: Auth, Realtime, PostgREST, edge functions, pg_cron, Vault. |
| Auth | **Better Auth**, replacing the hand-written auth scaffolded in `0932a38`. Email/password (sign-up, confirmation, reset, email change) and Google. Migrated bcrypt hashes keep working through a custom password verify. |
| Photos | **Garage** (S3-compatible object storage), behind a small storage interface. Not stored in Postgres. |
| Database | Postgres 17 + PostGIS. Business logic in TypeScript services, not SQL functions. |
| ORM | **Drizzle** (was Kysely). All code here is AI-written, so one schema file is the source of truth for tables, types and migrations, instead of hand-kept types next to hand-written migrations. |
| Local dev, CI, deploy | `compose.yaml` for dev and CI. Production runs the two images it builds, from one Compose stack per machine role in `deploy/` (PEB-34, [DEPLOY.md](DEPLOY.md)). |
| Hosting | A VPS runs Pangolin in front of the homelab machines. Every machine runs the same stack, with the database replicated between them by consensus. **Open** (PEB-41): the database setup that provides this; see the open questions. |
| Mobile shell | **Open** (PEB-35): Capacitor vs Expo, decided with both teammates. Blocks only mobile Google sign-in and push, nothing else. |
| API shape | Clean, uniform API. The frontend's API clients are rewritten to match; UI stays. |
| Compatibility | Behavior follows the contract docs **except** where they record a bug; each deliberate change is listed under *Behavior changes* below. |
| Dropped | Unused routes (legacy queue, `POST /api/connections/:id`, `/api/dining`, listing-compatibility, always-503 conversation routes, unused search-location routes), Active Friends, the event-group queue, Ticketmaster and dining ingestion, `dating_matches`. |
| Data | Production users and data are migrated: bcrypt hashes, Google identities, ids, garden ledger, photos byte-for-byte (into Garage), search areas with their expiry, and connections that a block ended. [DATA-MIGRATION.md](DATA-MIGRATION.md) maps every old table to its new one. |

## Stack

- **Runtime:** Node 22, TypeScript, pnpm.
- **HTTP:** Hono on `@hono/node-server`, zod validation with the schemas in `shared/`.
- **Database:** Postgres 17 + PostGIS. Drizzle ORM (node-postgres driver). Each module declares
  its tables in its own Drizzle schema file, combined under `backend/src/db/`; that schema is the
  single source of truth for tables and types. Migrations are generated from it with
  `drizzle-kit generate` and committed as SQL in `backend/migrations/`, with hand-written SQL
  for data migrations and what drizzle-kit cannot express (PostGIS, custom indexes). CI fails
  when the schema and the migrations are out of sync. Concurrency rules from the contract (per-pair and per-actor
  serialization, leases) use explicit transactions, row locks and advisory locks in
  the service layer.
- **Auth:** Better Auth mounted at `/api/auth/*`, on the same Postgres through its Drizzle adapter,
  with its tables in the same schema.
  Mail via SMTP (nodemailer, already in `backend/src/mail/`). Features read the signed-in
  user only through the auth middleware, so they don't depend on Better Auth directly.
- **Storage:** Garage, accessed through an S3 client behind a storage interface. One
  node in dev; replicas on the always-on machines in production (not the desktops).
- **Realtime:** WebSocket at `/api/realtime`, authenticated with the Better Auth session,
  fed by Postgres `LISTEN/NOTIFY` after commit. Same `changed` / `typing` semantics.
- **Jobs:** pg-boss (Postgres-backed queue and cron) for push dispatch, SB Engaged
  ingestion, work a request hands off (queued in the request's transaction), map-location
  purge.

## API conventions

- JSON everywhere. Errors: `{ "error": { "code": "snake_case_code", "message": "…", "details"?: … } }`
  with standard statuses (400 validation, 401 unauthenticated, 403 forbidden,
  404 not found, 409 conflict / stale revision, 429 rate limited, 503 unavailable).
  Better Auth's own `/api/auth/*` routes keep its formats.
- Optimistic concurrency via a `revision` field on writable resources; a stale
  revision returns 409 `revision_conflict`.
- Idempotent creates accept a client `requestId`.
- Rate limits are stored in Postgres, so they hold across instances.

## Layout

```
frontend/          React app: src/, tests/, public/, android/ (Capacitor), Vite configs, nginx image
backend/           new API: src/, migrations/, test/, Dockerfile
shared/            zod contracts, imported by relative path from frontend/ and backend/
docs/contract/     behavior of the old backend (reference)
compose.yaml       db, mail, garage; with `--profile app` also the api and web images
deploy/            production: a Compose stack per machine role, rollout and backup scripts
.env.example       every setting, for Compose, the API and Vite; copied to .env
```

## Plan

Done:

1. Clean up dead files (`f8896c5`, `ba0600f`).
2. Record the old backend's contract (`0f82d27`).
3. Remove the old backend (`9bd2d7d`); scaffold `server/` (now `backend/`) with database, auth,
   realtime and jobs (`0932a38`).

Next, in order. Each step is its own branch off `rebuild`, merged back when its
checks pass.

4. **Compose for dev, CI and deploy (PEB-34).** `compose.yaml` with `db`, `mail`
   (dev only), `garage`, and behind the `app` profile `api` and `web` (nginx). `pnpm dev`
   is the one command for dev, the root `.env.example` the one env file, and
   `.github/workflows/ci.yml` runs the checks and builds both images. A first deploy half is
   written: the stacks, rollout script and offsite backups in `deploy/`, the release and
   deploy jobs in CI, and the runbook [DEPLOY.md](DEPLOY.md). It has been rehearsed on one
   machine only, and it assumes one database server and nodes that are always on. Both
   assumptions are wrong for the intended hosting (see the open questions), so the database
   stack and the rollout are to be reworked once the database setup is chosen.
5. **Better Auth (PEB-36).** Done: Better Auth replaces the hand-written `backend/src/auth/`,
   with email/password and web Google, behind the same auth middleware and mail templates
   (see [backend/README.md](../backend/README.md#auth)), and the frontend signs in, keeps its
   session and calls the API through it (`frontend/src/auth/`). Not yet run on a device: the
   Android app's bearer-token path. Mobile Google sign-in waits for PEB-35.
6. **Garage storage (PEB-36).** Done: Garage is in Compose and photos go through the storage
   interface in `backend/src/storage/`.
7. **Port the domains (PEB-36),** test-first against `docs/contract/`. The shared foundation
   is done: every kept table, the rules more than one domain applies
   (`backend/src/rules/`), locks, revisions, idempotent requests, queued jobs and an empty
   router per module, all described in [backend/README.md](../backend/README.md). Each domain
   ports its server routes **and** its frontend client together, so the app works
   end to end against Compose after every step:
   1. Account, profile, photos
   2. Settings, garden, usage
   3. Blocks, reports, search locations
   4. Friends discovery, dating
   5. Connections, messaging (with realtime)
   6. Events, event picks, push, SB Engaged ingestion

   Then remove `@supabase/supabase-js`, the `supabase/` folder, and the `access_token` field
   the frontend's session still carries for clients that are not ported yet.
8. **Get off GCP (PEB-37).** Maps (MapLibre + Photon) can happen any time; push
   needs PEB-35.
9. **Remove class and demo leftovers (PEB-38).**
10. **Frontend dead code and structure (PEB-39).**
11. **Production data migration and cutover (PEB-40).** Needs a read-only dump of the
    **live** schema first (production was installed from the legacy bigint bundle,
    not only from migrations).

In parallel: **decide the mobile shell (PEB-35)** with both teammates. It gates only
mobile Google sign-in (step 5) and push (steps 7.6 and 8).

## Open questions

- **Mobile shell** (PEB-35): Capacitor or Expo. Better Auth has an Expo plugin; on
  Capacitor it would use the bearer plugin plus Custom Tabs and a deep-link return.
- **Hosting** (PEB-34, PEB-41): every homelab machine is to run the same stack, with the
  database replicated between them by consensus. Still to decide:
  - The database setup. Postgres has no consensus mode of its own. Postgres under Patroni
    with etcd keeps PostGIS, pg-boss and `LISTEN/NOTIFY`, which this backend relies on, and
    needs three voting machines that are always on.
  - How a machine that was off catches up to the current release before it serves traffic.
    The rollout in `deploy/` pushes over SSH and stops when a machine cannot be reached.
  - Whether photos stay in Garage or move into the replicated database.
  - Docker or Podman on every machine, the offsite backup target (Backblaze B2 or
    Cloudflare R2), and the trusted proxy hop count for Pangolin → Newt → nginx. Each of
    these is one value, listed at the top of [DEPLOY.md](DEPLOY.md).

  `deploy/` holds the earlier design until then: one database server, and nodes that are
  always on.

## Behavior changes from the old backend

Each entry names the contract section it changes. The section numbers in the auth entries
are those of [contract/platform-auth.md](contract/platform-auth.md).

- **Auth rate limits** (§1.7) are per client IP behind a configurable number of trusted proxy
  hops, stored in Postgres (was one in-memory bucket keyed by the proxy address): 30 per
  5 minutes for the routes that take a password, 30 per 5 minutes for following mailed links,
  20 per hour for the routes that send mail. One address gets at most 5 auth mails an hour.
- **Sessions** (§2.2, §2.5) are no longer a JWT plus a refresh token. A session is an opaque
  token checked against the database on every request: an HttpOnly cookie in the web app, a
  bearer token in the native app. It ends after 30 days without the app being opened (was
  never). Supabase sessions are not carried over, so everyone signs in again at cutover
  (§8 question 4).
- **Mailed links** (§2.3 flows 3 and 8, §2.4) open `/auth/confirm`, `/auth/reset` or
  `/auth/email-change` with a `token` parameter, and the page calls the API. They replace
  `/auth/callback` with a session in the URL, and no longer carry `returnTo`. They always open
  the web app: one requested from the Android app used to open the app through its URL scheme.
- **Confirmation** (§2.3 flows 1 to 3): a link signs in the first time it is used; used again
  it does nothing. Signing up again for an address that never confirmed replaces the earlier
  sign-up, so only the newest password and link work.
- **Magic-link sign-in** (§2.3 flow 5) is gone, and with it the leak in §8 question 12.
- **Changing the password** (§2.1 `secure_password_change`, §2.3 flows 10 and 11) asks for the
  current password instead of a recent sign-in or an emailed code. An account that only signs
  in with Google sets its first password through the reset link.
- **Changing the email** (§2.1 `double_confirm_changes`, §2.3 flow 9) still needs both
  addresses, but in order: the current address confirms first, which sends the link to the
  new one. Both mails used to go out at once.
- **Google sign-in** (§2.3 flow 6) returns with the session cookie set instead of tokens in the
  URL, and is web only (§8 question 1). It does not attach to a password account that never
  confirmed its email; the user confirms or resets the password first.
- **`POST /api/auth/email`** (§2.6) is dropped. The frontend never called it, and it told
  anyone whether an address has an account.
- **Passwords** (§7.6) set from now on are hashed with argon2id. A bcrypt hash carried over
  from Supabase keeps working and stays until its owner changes or resets the password.
- **Realtime** (§3.1, §3.4): the socket authenticates with the session, so there is no token
  to refresh on it. A socket closes within 30 seconds of its session ending.
- **Error codes** on `/api/auth/*` are Better Auth's, for example `INVALID_EMAIL_OR_PASSWORD`
  and `EMAIL_NOT_VERIFIED` where Supabase said `invalid_credentials` and `email_not_confirmed`.
- **A mailed link acts only when its button is pressed** (§2.3 flow 3, §2.4), because mail
  scanners open links. The page removes the token from the address bar once it has read it.
- **Setting a new password from a reset link** (§2.3 flow 8) no longer signs the user in. They
  see "Password updated" and sign in.
- **Changing the password signs the other devices out** (§2.3 flow 10), and the notice says so.
- **The app needs one answer from the API before it opens** (§2.2, §2.3 flow 13). Offline it
  waits on its start screen; a stored Supabase session used to let it open signed in.
- **The native app signs out even when offline** (§2.3 flow 12). A browser cannot, because only
  the API can remove its cookie, and says so.
- **Signing in with an unconfirmed address** (§2.3 flows 2 and 4) offers to send the link again.
- **Google** (§2.3 flow 6): the button shows only when the API offers Google and never in the
  native app, and a failed sign-in shows its reason on `/login`.
- **Rate-limit messages** (§1.7) say how long to wait.
- **A suspended account** (§7.6) is signed out on its device, and sign-in says it is suspended.
- **The Android app** (§1.2, §2.4) registers no URL scheme, since no mailed link opens it, and
  sends its requests through the WebView, so CORS applies to them.
- **The development sign-in button and the Android development sign-in are gone** (§2.3 flows
  4 and 14).

The entries below come from the shared rules and schema. Section numbers are those of
[contract/matchmaking-safety.md](contract/matchmaking-safety.md) unless another document is
named.

- **Mutual Friends requests** (§2.2, §5.3) connect the two at once. The second request used to
  fail.
- **After an unblock** (§2.7; social-events.md §5.2) either person can send a new request, which
  starts the connection over. A stale row used to refuse every new request.
- **A blocked person cannot remove the shared connection** (§5.3): declining, cancelling and
  disconnecting act only on a connection that still stands.
- **A block hides the conversation** (§2.7) from both inboxes. It used to stay listed with the
  other person's messages hidden.
- **Reports outlive the account that filed them** (§4.4). Deleting the account used to delete
  them.
- **Deleting an account deletes its conversations and messages** for both people. The old
  system kept the rows with no sender, where nobody could read them.
- **Distance** (§5.3; social-events.md §1.5) is computed one way, by PostGIS, in miles. There
  were three computations that disagreed slightly.
- **The 18+ rule** (account-profile.md §3.2, §3.7) is judged on the campus date
  (America/New_York) everywhere. The account save and the Garden used the UTC date.
- **Interest embeddings are gone** (account-profile.md §6; social-events.md §2.7.6). Only
  dropped features read them, so saving interests no longer calls a model.
- **The daily request limit** (§2.8) is one counter and answers 429 `request_limit` with the
  allowance in `details`.
- **Connecting across modes** (§2.6) answers 409 `connection_mode_conflict`, and a pair the
  rules do not allow answers 403 `connection_unavailable`.
- **A person the viewer may not see** has no name in a list (social-events.md §2.1). It used to
  be `"Account <uuid>"`.
- **Discoverability** (§2.1): only the current rule applies, so someone who was discoverable
  under the legacy rule alone (a complete old profile with no photo or Friends setup) is hidden
  until they add both. A user with no settings row has the defaults; the old rule required a
  valid row.
- **A device-assisted search area** (§2.9, §5.3) works only while the location setting is on.
  The old map flow checked the setting once.
- **Search areas keep their expiry** (§2.9), so after cutover most users choose their area
  again within 30 days.
- **SB Engaged ingestion** (social-events.md §2.7) no longer splits into a producer and a
  mirror.
