# Backend rebuild

This plan records the backend migration. See [launch scope](product/LAUNCH-SCOPE.md) for current UI work.

The rebuild replaces the Express + Supabase backend with a self-hosted
TypeScript + Postgres backend, keeps the React frontend's UI, and migrates production
users and data at cutover. The old backend's behavior is recorded in
[archive/contract/](archive/contract/README.md); the previous implementation remains in Git history.

Tracked in Jira as the **Clean Slop** epic (PEB-33). This file is the plan of record:
when it and a ticket disagree, fix whichever is wrong in the same change.

**Priority:** clean up the repository. Every step deletes what it replaces, and no new
work goes on top of clutter.

## Decisions (updated 2026-12-20)

| Topic | Decision |
| --- | --- |
| Supabase | Removed entirely: Auth, Realtime, PostgREST, edge functions, pg_cron, Vault. |
| Auth | **Better Auth**, replacing the hand-written auth scaffolded in `0932a38`. Email/password (sign-up, confirmation, reset, email change) and Google. Migrated bcrypt hashes keep working through a custom password verify. |
| Photos | Stored in **Postgres**, as bytes in a table of the photos module, so a photo and its row change in one transaction and there is one thing to run, replicate and back up. Decided 2026-12-17; it reverses the earlier choice of Garage, and the object store is removed with the photos port. |
| Database | Postgres 17 + PostGIS. Business logic in TypeScript services, not SQL functions. |
| ORM | **Drizzle** (was Kysely). All code here is AI-written, so one schema file is the source of truth for tables, types and migrations, instead of hand-kept types next to hand-written migrations. |
| Local dev, CI, deploy | `compose.yaml` for dev and CI. Production runs the two images it builds, from one Compose stack per machine role in `deploy/` ([DEPLOY.md](DEPLOY.md)). Local dev is PEB-34; production hosting is PEB-41. |
| Hosting | A VPS runs Pangolin in front of the homelab machines. Every homelab machine runs the same stack, database included: Postgres replicated under **Patroni with etcd**, with three always-on voters (the two servers and one more always-on machine). Decided 2026-12-17 (PEB-41). The stacks in `deploy/` are being reworked for it. |
| Cloud projects | Every cloud project from the class (GCP/Firebase `cse416-meet-people`, both Supabase projects) is deleted. The one still needed, a team-owned Firebase project for FCM only, is defined with **OpenTofu** in this repo (decided 2026-12-20, PEB-37). |
| Mobile shell | **Capacitor stays** (PEB-35, decided 2026-12-17). No Expo migration. Mobile Google sign-in is built on Capacitor, with Custom Tabs and a deep-link return; push stays on FCM. |
| API shape | Clean, uniform API. The frontend's API clients are rewritten to match; UI stays. |
| Compatibility | Behavior follows the contract docs **except** where they record a bug; each deliberate change is listed under *Behavior changes* below. |
| Dropped | Unused routes (legacy queue, `POST /api/connections/:id`, `/api/dining`, listing-compatibility, always-503 conversation routes, unused search-location routes), Active Friends, the event-group queue, Ticketmaster and dining ingestion, `dating_matches`. |
| Data | Production users and data are migrated: bcrypt hashes, Google identities, ids, garden ledger, photos byte-for-byte, search areas with their expiry, and connections that a block ended. [DATA-MIGRATION.md](DATA-MIGRATION.md) maps every old table to its new one. |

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
- **Photos:** bytes in Postgres, in a table of the photos module, served through the API
  under the rules for who may see them. No object store.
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
docs/archive/contract/     behavior of the old backend (reference)
compose.yaml       db, mail; with `--profile app` also the api and web images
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

4. **Compose for local dev (PEB-34).** Done: `compose.yaml` with `db` and `mail`, and behind
   the `app` profile `api` and `web` (nginx) to run the built images locally. `pnpm dev` is
   the one command for dev and the root `.env.example` the one env file. On 2026-12-20 the
   ticket was narrowed to local dev and closed.

   **Production hosting (PEB-41), not part of PEB-34.** A first version is written, but CI
   and the deploy have never run (no self-hosted runner is registered yet).
   `.github/workflows/ci.yml` runs the checks and builds both images; the stacks, rollout
   script and offsite backups are in `deploy/`, and the runbook is [DEPLOY.md](DEPLOY.md).
   Production, as decided on
   2026-12-17: every homelab machine runs the same stack (`deploy/node/`); Postgres is
   replicated under Patroni, synchronous to the other always-on server, with three etcd voters
   (the two servers and the VPS, `deploy/voter/`); the API reaches the leader through HAProxy
   on its own machine; each machine's keeper pulls the current release from etcd, one machine at
   a time, also after it slept; one offsite dump a night. `deploy/rehearsal/rehearse.sh` runs
   the whole design on one computer and drills failover, sleep, lost voters, releases, a broken
   release, a database image update and a restore. Not yet run on the real machines; the
   hosting values below are still open.
5. **Better Auth (PEB-36).** Done: Better Auth replaces the hand-written `backend/src/auth/`,
   with email/password and Google, behind the same auth middleware and mail templates
   (see [backend/README.md](../backend/README.md#auth)), and the frontend signs in, keeps its
   session and calls the API through it (`frontend/src/auth/`). Google sign-in in the Android
   app uses a Custom Tab and the web OAuth client: the API returns to
   `garden.pebble.android[.dev]://google` with a single-use code that the app trades, with its
   PKCE verifier, for its bearer token (`backend/src/auth/native-google.ts`). Not yet run on a
   device: the bearer-token path and mobile Google sign-in. PEB-36 is in review until a teammate
   tests both on an Android device.
6. **Photo storage (PEB-36).** Done: photos are stored in Postgres. Garage and a storage
   interface were added first; on 2026-12-17 photos moved into Postgres, and the photos port
   (step 7.1) removed the object store from the backend, Compose, CI and the env files.
7. **Port the domains (PEB-36),** test-first against `docs/archive/contract/`. The shared foundation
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

   All six are ported and merged, and the frontend no longer has `@supabase/supabase-js`, the
   `supabase/` folder or the session's `access_token`. Every screen was walked in a browser
   against the new API with made-up users on 2026-12-18 (web and mobile entries; not yet the
   Android app).
8. **Get off GCP (PEB-37).** Rescoped on 2026-12-20: delete every old cloud project and create
   the one still needed with OpenTofu. Done in code: maps use MapLibre + Photon, no
   `FIREBASE_*`, `*.web.app` or Google Maps references remain, push is built on FCM HTTP v1, and
   hosting leaves GCP with PEB-41. [infra/](../infra/README.md) holds the OpenTofu for the
   Firebase project (no billing, both Android apps, an FCM-only sender service account; the project itself is made in the console); it was
   applied to `pebble-garden` on 2026-12-20, and the sender's key passed a dry-run send to FCM. The legal copy no longer names Google Maps,
   Supabase, Firebase Hosting or Cloud Run (2026-12-20). Left:
   1. The Google sign-in OAuth client, made by hand in `pebble-garden` under PEB-36 (steps in
      infra/README.md).
   2. An app build with the new `google-services.json` (already in `frontend/android/app/`), a
      push received on a phone, and the new `FCM_SERVICE_ACCOUNT_JSON`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the
      deploy secrets.
   3. Delete `cse416-meet-people` once that build is out, and the Supabase projects
      (production `wacgxhsdhrqigrmqaonc`, sandbox `wixdiotkntapwrbibaom`) only after the
      cutover (step 11) and a final dump.
9. **Remove class and demo leftovers (PEB-38).** Done in code: no `cse416`, `meetpeople` or demo
   leftovers remain outside `docs/archive/contract/` and `google-services.json`. The Android release
   script and `shared/targets.json` are gone; [ANDROID-RELEASE.md](ANDROID-RELEASE.md) describes
   the build by hand.
10. **Frontend dead code and structure (PEB-39).** Done: screens live in `frontend/src/features/<area>/`
    beside their clients, `src/design/` owns shared controls, and the CSS is one base
    (now `design/styles/base.css`) plus a sheet per feature (12,918 lines before, 6,485 after). knip runs in CI
    and finds nothing in the frontend. Screenshots of about 89 screens, compared pixel by pixel
    after every step, show no change; the QA skill now uses that screenshot comparison.
11. **Production data migration and cutover (PEB-40).** The importer is built
    (`pnpm --filter @pebble/backend import:legacy --from <old> --to <new>`, see
    [DATA-MIGRATION.md](DATA-MIGRATION.md)): it reads the old database in one read-only
    snapshot, writes the new one in one transaction, checks counts, Garden balances, photo bytes
    and password hashes before it commits, and gives the same ids on every run. On 2026-12-20 a
    read-only dump of the live database (kept off the repo) showed the legacy bigint messages
    tables and the old request-allowance trigger; the importer now reads both, and a rehearsal
    on that dump committed with every check passing and nothing left for a decision. PEB-40 is
    done; the dashboard auth settings, the sign-out announcement and the hand checks are in
    PEB-50, and the cutover waits on production hosting (PEB-41). Cutover: stop the old API, dump the
    old database (the rollback copy), migrate the new one, import, settle every row the report
    leaves for a decision, spot-check by signing in, then start the new API and point traffic
    at it. Rollback: stop the new API, start the old one on its unchanged database, discard the
    new one; whatever was written to the new system in between is lost.

## Open questions

- **iOS:** finish it or drop it. Only the Android project exists.
- **Hosting values** (PEB-41): which two machines are the always-on servers and which sleep,
  the WireGuard network, `DB_PASSWORD`, Docker or Podman on every machine, the offsite backup
  target (Backblaze B2 or Cloudflare R2), the trusted proxy hop count for Pangolin → Newt →
  nginx, how CI reaches a machine over SSH, the public hostnames, and public or private
  images. [DEPLOY.md](DEPLOY.md) lists each.
- **Backups:** one dump a night, so losing every disk at once loses up to a day. WAL archiving
  would shrink that, at the cost of another tool.
- **etcd has no authentication**; WireGuard is the boundary, so whoever is on it can choose the
  release every machine runs.

## Behavior changes from the old backend

Each entry names the contract section it changes. The section numbers in the auth entries
are those of [archive/contract/platform-auth.md](archive/contract/platform-auth.md).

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
  URL. In the Android app it runs in a Custom Tab and returns a single-use code instead of tokens
  (§8 question 1). It does not attach to a password account that never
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
- **Google** (§2.3 flow 6): the button shows only when the API offers Google, in the
  browser and in the Android app, and a cancelled or refused sign-in shows its reason on `/login`.
- **Rate-limit messages** (§1.7) say how long to wait.
- **A suspended account** (§7.6) is signed out on its device, and sign-in says it is suspended.
- **The Android app** (§1.2, §2.4) registers only `<application id>://google`, for Google sign-in (no
  mailed link opens it), and
  sends its requests through the WebView, so CORS applies to them.
- **The development sign-in button and the Android development sign-in are gone** (§2.3 flows
  4 and 14).

The entries below come from the shared rules and schema. Section numbers are those of
[archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md) unless another document is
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

The entries below come from the domain ports, one group per area.

Blocks and reports ([archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md)):

- **The safety routes** (§1.10) are `/api/blocks` and `/api/reports`; they replace
  `/api/matchmaking/safety/*`. Answers no longer carry `enforcement`, `displayName` or
  `outgoingBlocked`. Unblocking answers 204 and a new report 201. The block list is paged,
  newest first. The 502 and 503 "could not be confirmed" answers are gone, and a query string
  or a body on a block or unblock is no longer refused.
- **Blocking an id that belongs to no account** (§2.6) answers 404. It was 400.
- **The report limit** (§2.6) answers 429 `report_limit` with `Retry-After` and, in `details`,
  the moment the next report fits. It was `rate_limited` with a fixed sentence.
- **Block and report routes are rate limited** (§1.0): 30 blocks or unblocks a minute, and 30
  reports a minute.
- **Timestamps** (§5.2 item 6): `receivedAt` and `blockedAt` are ISO with milliseconds, and
  `blockedAt` is never null. A report's receipt is identical on the first answer, a replay and
  a later readback.
- **The report form recovers.** A refusal leaves it open, and a receipt check that finds
  nothing reopens it. Any failure used to lock it for good.
- **The note under "Block"** reads "Blocking hides you and this account from each other and
  ends any connection or request between you. Unblocking does not bring a connection back."

Connections, conversations and live updates
([archive/contract/social-events.md](archive/contract/social-events.md)):

- **Errors** (§1.2) use the API's `{ error: { code, message } }`. A conversation or connection
  the viewer cannot use answers 404 `not_found` on every route. It was 403, and the
  conversation's `canSend` flag is gone.
- **The connection lists** (§1.3 C2) are three paged lists (connections, incoming requests,
  sent requests) instead of one document. Connections are ordered by when the two connected,
  and timestamps are to the millisecond.
- **The request allowance** (§1.3 C1) is read at `/api/connections/requests/allowance`.
- **Decline, cancel and disconnect** (§1.3 C6, C7) are three routes, and each removes only what
  it names: declining or cancelling a request that was accepted meanwhile answers 409
  `request_already_accepted` (it used to delete the connection), and disconnecting leaves a
  waiting request alone. Each answers 204, also when there was nothing to remove; cancelling
  something already gone used to be 409, and cancel no longer takes `requestedAt`.
- **Accepting with no incoming request** (§1.3 C5) answers 409 `no_incoming_request`. It was 403.
- **Asking about your own connection to yourself** (§1.3 C3) answers 400 `invalid_target`.
- **The Requests screen** (§2.1.8) accepts through one route. It used to choose a Friends or a
  Dating route by mode.
- **The inbox** (§1.4 M2) is paged by cursor instead of `?page=N` and `hasMore`. A conversation
  names the other person as `person`; `kind` and `participants` are gone, and fields are
  camelCase. An empty conversation sorts by when it was created.
- **A conversation's history** (§1.4 M3) is two reads: the conversation, and its messages
  newest first with a cursor. `before` and `after` are gone.
- **Sending a message** (§1.4 M4) takes `requestId` (was `clientRequestId`) and answers 201.
  The same id with other content answers 409 `request_conflict`, and a retry after a block or a
  disconnect answers 404. The limit of 30 a minute counts requests, refused ones and replays
  included, and answers 429 `rate_limited` with `Retry-After`; it used to count stored messages.
- **A read position with no message** (§1.4 M5) answers 400 `invalid_read_position`. It was 403.
- **Typing** (§1.4 M6) takes `{ typing }` only and answers 204. The event carries no `isGroup`.
- **A message always has a sender** (§2.2.4), since deleting an account deletes its messages.
- **Live updates** (platform-auth.md §3.4) are best effort. The API tells every open app to
  read again after it lost and regained its subscription in the database, and the app reads
  again whenever its socket opens. A lost subscription used to leave the server deaf or end the
  process, and a publish to many people could exceed the size limit of a notification.
- **The chat** no longer loses a message once earlier pages are loaded, and no longer re-posts
  the read position on every refetch.

Search locations and maps ([archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md)):

- **Google Maps is gone.** The map is MapLibre GL with OpenFreeMap tiles, and place search and
  naming go through Photon (`PHOTON_URL`, the public server by default) from the API, never from
  the browser. Photon receives only the search text or the pin rounded to about 1 km.
- **The location routes** (§1.9) are four: geocode, reverse-geocode, create an area, read your
  own area. The map config, the place catalogue (`/places`, `/resolve`, `/browser`) and map
  tickets are gone.
- **Removed because they existed only for Google's terms** (§2.10): map tickets and their
  signing key, session-token derivation, the `GOOGLE_MAPS_STORAGE_APPROVED` gate, the table of
  Google place ids, the 29-day expiry of map picks, and the global daily lookup cap. New areas
  never expire; imported ones keep their expiry.
- **Areas are not split into home and temporary**, and the `geocoded-area` and `device-reported`
  origins are gone (imported as `place-search` and `device-assisted`).
- **The purge** (§3.2) runs every 15 minutes over every area, not only map picks.
- **Lookups are limited per user** in Postgres (60 a minute, shared by both lookups) and answer
  503 `geocoder_unavailable` when Photon fails.
- **The legal pages credit OpenFreeMap, OpenMapTiles and OpenStreetMap.** The privacy section
  "Search maps and Google" still describes Google and must be rewritten.

Events, event picks and push ([archive/contract/social-events.md](archive/contract/social-events.md),
[archive/contract/platform-auth.md](archive/contract/platform-auth.md) for push):

- **The events directory** (§1.5 E1, E2) is public and paged by cursor, `{ items, nextCursor,
  categories }`, with camelCase fields; the site keeps its numbered pages. Distance comes from
  PostGIS. The 503 "not configured" answer is gone, and a bad id answers 400.
- **Event picks** (§1.7 P1) answer 404 instead of 403 for a conversation the viewer cannot use.
  The 20-interest cap is gone (people with up to 30 interests got a 503), and so is the 5 s
  timeout.
- **SB Engaged ingestion** (§2.7, §3) runs as two scheduled jobs on pg-boss: `events-sync`
  hourly at :17 and `events-photo-lookups` every 5 minutes. Ticketmaster and dining are dropped.
  Posters are stored as URLs.
- **Push devices** (platform-auth.md §4.1) require `platform` (`android` or `ios`), are rate
  limited, and an account keeps its 10 most recent devices.
- **Push delivery** (platform-auth.md §4.2, §4.3) is the scheduled job `push-dispatch`, every
  minute, through FCM HTTP v1 with a service account from `FCM_SERVICE_ACCOUNT_JSON` (without it
  nothing is sent). `FIREBASE_PROJECT_ID`, `PUSH_DISPATCH_ENABLED` and application default
  credentials are gone. Retries back off (1, 2, 4, 8 minutes), and a notification that no longer
  has a point when it is sent (a block, notifications off, a ban, a withdrawn request, a message
  already read) is dropped. `dating_match` notifications are gone.
- **The push setting** says "messages, connection requests and accepted requests".

Settings, the Garden and usage ([archive/contract/account-profile.md](archive/contract/account-profile.md)):

- **Settings** (S1, S2) are one document of eight switches, `{ revision, settings }`, without
  `masters` or `effective`; a stale save answers 409 `revision_conflict`. The `plans` setting
  is dropped (it belonged to event groups).
- **The Garden** (G1, G2, §3.7) runs one command at a time at `/api/garden/commands`, under
  the user's lock and idempotent by request id. Its limit is 120 a minute per user (was per
  address, before sign-in). Refusals are 409 with their own codes (`insufficient_balance`,
  `item_unavailable`, `reward_unavailable`, `nothing_to_undo`, `balance_limit`), and 403
  `garden_unavailable` before onboarding or under 18. `revision` is `expectedRevision` and `id`
  is `itemId`; `community`, `earnedChapters`, `freshStart`, `weekDays` and `profileEligible`
  are gone. Social rewards count messages from when the two connected. Test funds are gone.
- **Usage** (U4 to U6): your own activity is `GET /api/usage` (`lastSeen` is `lastSeenAt`). The
  admin list is paged by id and the dashboard sorts it; `avatarUrl` is gone and
  `hasUploadedPhoto` is `hasPhoto`. The admin photo is the stored photo, not a 96×96
  thumbnail, and is not cached. Admins are listed in `DASHBOARD_ADMIN_USER_IDS`.

Friends, Dating and the schedule ([archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md)):

- **The routes** are `/api/friends`, `/api/dating` and `/api/schedule`: preferences, status,
  recommendations and requests per mode, and the schedule's time zone, sharing choice and weekly
  free times. Scoring is ported unchanged; candidates are chosen in one SQL statement from the
  shared rules, and a card shows a shared free time only as a weekday and a part of the day.
- **Dating has one revision** (§1.6, §2.14) for its details and its search, instead of two, and
  switching Dating on or off checks it (§1.7). The search area is a plain id; the old
  `searchArea.source` and `resolvedLocationRef` fields are gone.
- **The schedule's own save writes the time zone** (§1.5). The account save no longer does.
- **Overlapping free times on one day are refused**, and an unknown time zone is refused.
- **Any refused request to connect from a card** shows "request not sent". Only the daily limit
  used to.

Account, profile and photos ([archive/contract/account-profile.md](archive/contract/account-profile.md)):

- **The routes** are `/api/account` (the account summary, onboarding, deleting the account),
  `/api/profile` (your own profile, its optional details and its customization) and
  `/api/profiles/:userId` (what another person may see), and `/api/photos`. The four-chapter
  account document and the single profile-photo slot are gone.
- **Onboarding is one call** that saves the name, the username and the birthday once. Saving the
  profile refuses fields it does not know.
- **Another person's profile answers 404** when the viewer may not see it, the same as when there
  is no such person.
- **Photos are stored in Postgres.** An upload (JPEG, PNG or WebP, at most 5 MiB) is turned
  upright, fitted inside 512 by 512, laid over the app's background where it is transparent and
  stored as a JPEG at quality 80; nothing else of the original is kept. A person has at most four,
  each with an optional caption of up to 40 characters. Photos load by id, are served
  `no-store` like every API answer, and only to someone who may see their owner.
- **Deleting the account** takes `{ "confirm": "DELETE" }` and answers 204. Photos go in the
  same transaction as the rest, since there is no object to clean up afterwards.
- **Account settings and the weekly availability** are no longer edited from the profile:
  settings live on `/api/settings`, and free times on `/api/schedule`.

Integration across the domains:

- **One audience for a name, a profile and photos** ([archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md)
  §2.1; [archive/contract/account-profile.md](archive/contract/account-profile.md) §3.6): the person
  themself, their contacts, the other side of a waiting request while both are discoverable,
  and anyone Friends or Dating may show them to right now. A block either way hides all of it.
  Discovery cards carry the person's name, and `GET /api/profiles/:userId` answers for them.
- **Card interests** list the ranked ones first and then the rest in the order they were added
  (was byte order).
- **Message bodies and photo captions** refuse a NUL or half a surrogate pair, and count length
  in characters, so an emoji counts once ([archive/contract/social-events.md](archive/contract/social-events.md)
  §1.4 M4). Every stored text uses the one rule in `shared/text.ts`.
- **A request whose own account is deleted while it runs** answers 401 instead of 500.
- **A ban always has an end** ([archive/contract/platform-auth.md](archive/contract/platform-auth.md) §7.6): the
  database refuses `banned_until = 'infinity'`, so the API and the rules agree on who is banned.
- **Friends and Dating claim their search area through the locations module**, which answers 400
  `search_area_unavailable` for an area that is not the user's, was chosen for the other mode or
  is no longer usable, and holds it so the purge cannot delete it before the save commits.

- **Delete account is in Settings**, under Account & security, as the legal copy says. It used to
  be reachable only from the under-18 screen.
- **Weekly free times** are edited in Profile → Interests and in the availability dialog, and save
  with their own button on `PUT /api/schedule/windows`, apart from the profile save.
- **The blocked-accounts list names each person** ([archive/contract/matchmaking-safety.md](archive/contract/matchmaking-safety.md)
  X1): `GET /api/blocks` carries the blocked person's display name, which the old answer left
  null. Only the blocker sees it.
- **While the database cannot be reached** a request answers 503 `database_unavailable` within
  about 5 seconds, instead of a 500 after the driver gives up.
- **Both sites send security headers** from nginx (`nosniff`, `X-Frame-Options: DENY`, a
  referrer policy, a permissions policy, HSTS) and hide nginx's version. There is no
  Content-Security-Policy yet.
