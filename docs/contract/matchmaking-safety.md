# Matchmaking & Safety — backend behavioural contract

Scope: everything under `/api/matchmaking` except `profile-details`, `profile-customization`, `detailed-settings`, `profile-photo`, `account`, `account-profile` and `profile`. Those are in `account-profile.md`; event listings are in `social-events.md`.

Areas covered: Friends discovery, Dating, Active Friends, the legacy queue, scoring, search locations, safety (blocks and reports), and matching notifications.

**Source state.** Repo `/home/aidan/Projects/pebble`, branch `rebuild`. Every claim describes the **final effective definition** after all migrations in `supabase/migrations`. When code and docs disagree, this follows the code. Nothing was executed.

**Purpose.** The rewrite (TypeScript + plain Postgres, no Supabase) must be indistinguishable from today's backend to the unchanged React client. HTTP shapes, status codes and `code` strings are part of the contract.

## Legend

### Citation abbreviations

All paths below are under `supabase/migrations/` unless a full path is given.

| Abbrev | File |
|---|---|
| P / PP | `20261027000000_product_prerequisites.sql` |
| SS | `supabase/schema-sources/` (legacy production bundle) |
| SIG / MS | `20261028000000_matching_signals.sql` |
| DR | `20261028000100_dating_rules.sql` |
| FD | `20261028000200_friends_discovery.sql` |
| AF | `20261028000300_active_friends.sql` |
| DD / DPD | `20261029000000_discovery_profile_details.sql` |
| RM | `20261029000100_relationship_modes.sql` |
| FDD | `20261029000200_friends_discovery_default.sql` |
| AT | `20261029000300_dating_automatic_targets.sql` |
| FDS | `20261030000200_friends_discovery_status.sql` |
| GSL / GL | `20261030000000_google_search_locations.sql` |
| PO | `20261116030000_progressive_onboarding.sql` |
| PC | `20261116040000_profile_customization.sql` |
| CP | `20261116050000_photo_captions_prompts.sql` |
| QM | `20260925000005_queue_and_matching.sql` |
| EGQ | `20261009060000_event_group_queue.sql` |
| RT | `20261115030000_messaging_realtime.sql` |

### Source-report tags

Parts of §2–§5 were extracted from four SQL analyses. A block tagged `[Safety §n]`, `[Locations §n]`, `[Dating §n]` or `[Friends/Active §n]` came from that report. Inside such a block, a bare "§n" means section *n of the same report*. This table maps those numbers to sections of this document.

| Report | Its sections → this document |
|---|---|
| Safety | §0 → §0.1; §1 → §2.6; §2 → §2.7; §3 → §2.8; §4 → §2.1; §5 → §4.4; §6 → §3; §7 → §5.3 |
| Locations | §1 → §2.9; §2 → §2.10; §3 → §2.11; §4 → §2.12; §5 → §4.2; §6 → §3; §7 → §5.3 |
| Dating | §0 → §2.13; §1 → §2.14; §2 → §2.15; §3/§4 → §2.16; §6 → §4.3; §7 → §5.3 |
| Friends/Active | §1 → §2.1; §2 → §2.2; §3 → §2.3; §4 → §2.4; §5 → §2.17; §6 → §2.18; §7 → §4.1; §8 → §3; §9 → §5.3 |

### Conventions

- An RPC "raises X" means a Postgres `SQLSTATE` / custom `errcode`. The API maps these to HTTP per router (§1).
- In the rewrite, the RPCs become ordinary service functions. The SQLSTATE → HTTP mapping must still produce the same HTTP results.

---

## 0. Read first: what actually runs in production

### 0.1 Production uses the legacy bundle, not the migration chain, for social/safety [Safety §0]

**Production does not run the SQL in `supabase/migrations` for this scope.** `tests/integration/local/rehearse-production-upgrade.mjs:69-79` says production uses "legacy bigint messaging". It runs the pre-1027 migrations, then the legacy bundle from `scripts/product-schema.mjs` (sources in `supabase/schema-sources/*.sql`), and only then the later migrations. `20261027000000_product_prerequisites.sql` is skipped entirely when `safety_private` already exists (`:9-22`). Everything else in this document describes the native UUID chain. The bullets below list where production differs.

Bundle order is at `scripts/product-schema.mjs:5-20,49-52`.

- **Request limit.** `SS/safety-owner-contact-migration.sql:116-127` replaces `connections_before_insert()`. In this version:
  - It counts **`public.connections` rows** where `initiated_by=actor` and `created_at > now()-24h`, not log rows. Cancelling or removing a request therefore gives the allowance back.
  - Over the limit it raises **42501** "Connection request rate limit exceeded", not CON04.
  - It never writes `connection_request_log`. So `get_connection_request_allowance()` reads a log that stops growing and will always show nearly all 10 remaining.
  - It also takes `lock_pair`, raises 42501 'Actor-bound request required' and 42501 'Contact unavailable' on a block.
  - The log table already exists (from `20261013130000`), so `20261031000100` returns early and its `aa_` trigger is never installed.
  - Whether production really has this body depends on the actual apply order (see section 7).
- **Messaging.** Production has bigint `public.conversations(user_a,user_b)` and `messages(read_at)`, plus `safety_private.guard_conversations` / `guard_messages` triggers (`SS/safety-owner-contact-migration.sql:130-157`). Both reject inserts and receipts unless `contact_allowed`.
- **Legacy `social_history`** (`SS/social-contact-migration.sql:160-173`) does **not** hide the blocked sender's history. Native does hide it (via `messaging_hidden`).
- **Extra tables in production:** `social_private.conversations(legacy_id bigint PK→conversations, id uuid unique)`, `social_private.messages(legacy_id, id)` and `social_private.read_states(conversation_id, actor_id, seq)`. `send_requests.message_id` is bigint there (`SS/social-contact-migration.sql:15-34`).
- **Unchanged in production:** `social_connection`, `connection_state`, the block and report RPCs, and `guard_blocks` / `guard_connections`.

**Additional production findings [Friends/Active §10, from its resend].** None of these were verified against a live database.

- **How production was built.**
  - P is *generated* by `scripts/generate-product-migrations.mjs` via `buildProductSchema('uuid')`. It is wrapped in a DO block that returns immediately when `to_regnamespace('safety_private')` exists; in that case it only asserts that a few RPCs exist.
  - Production and sandbox were activated by `scripts/deploy-product-schema.mjs` (called from `deploy-stages.mjs:20`). That script uses `buildProductSchema()` with the **default `'legacy'` variant**, version `canonical-product-v1`, and records the hash in `deployment_private.product_versions`. It refuses to run if the hash has drifted.
- **What the legacy bundle contains:**
  - `production-contact-reconciliation.sql`:
    - refuses to run if any contact data exists;
    - moves UUID conversations, messages and participants into a `messaging_archive` schema;
    - drops the `messaging_sync_connection` trigger;
    - revokes the `messaging_*` and `connection_*` functions.
  - Bigint `conversations` and `messages` recreated from init_schema.
  - The `connections_after_update` trigger from `20260925000004`: on pending→accepted it runs `insert conversations(user_a,user_b) ON CONFLICT DO NOTHING`.
  - `20260925000008_messaging`.
  - `SS/social-contact-migration.sql` and `SS/safety-owner-contact-migration.sql`. The UUID variant uses the uuid-social-contact and uuid-safety-owner sources instead.
- **Effect on accepting a Friends request in production.**
  - Accepting creates a bigint `public.conversations` row.
  - `connection_state.conversationId` = `social_private.conversations.id`, a UUID alias of that bigint conversation (`SS/social-contact-migration.sql:101-106`; alias table at `:15-50`). It is not the `source_key='direct:a:b'` UUID chat.
  - `social_connection` itself is identical in both variants.
- **Identical in both bundles:** the legacy-queue / `active_private` code and `get_friends_runtime`.
- `20261029000150_uuid_relationship_projection` only applies when `conversations.id` is a uuid. On legacy, `social_inbox` is RM's bigint-alias version (RM:192).
- **Realtime (RT)** has legacy branches: `notify_legacy`, and triggers on `social_private.read_states` when `conversation_participants` is absent.
- **CON04 on production depends on applied history.** `20261031000100` creates `connection_request_log` and the `aa_connection_request_allowance` trigger (CON04 at ≥10 per 24 h) only when the table is missing. If `20261013130000` ran before the archive step, the log and `trg_connections_before_insert` remain instead.
  - Contrast with the Safety report above: if the legacy SS body replaced `connections_before_insert`, the error is 42501 instead.
  - Verify on the live database with `pg_trigger` on `public.connections` and `to_regclass('public.connection_request_log')`.
- **Unverified:** whether pg_cron exists in production (if not, there is no active-expiry job) and whether `active_friends_private.policy.enabled` is true.

### 0.2 Other deployment facts that change behaviour

- **Matching is on whenever the Supabase credentials are set.** It needs `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SERVICE_ROLE_KEY` (`api/index.ts:67-83`).
  - Without the service key, `datingScoring`, `friendsScoring` and `activeWorker` are `null`. Then:
    - `/friends/*` returns 503 except `/friends/setup`.
    - `/dating/recommendations` returns 503.
    - `/dating/candidate` falls back to `find_dating_candidate`.
    - Active Friends reports `enabled:false`, and matching-starting actions return 503.
- **The map picker is on only when all of these hold** (`api/index.ts:84-86`):
  - `GOOGLE_MAPS_STORAGE_APPROVED=true`;
  - `GOOGLE_MAPS_OAUTH_PROJECT` or `GOOGLE_MAPS_SERVER_API_KEY` is set;
  - `SEARCH_LOCATION_SIGNING_KEY` (64 hex chars) is set.

  Otherwise `GET /search-locations/map/config` returns `{available:false}`. Every other map route returns 503 'Map search is not configured yet.'.
- **The same 32-byte signing key must also be in the database** (`location_private.map_signing_key`, §2.10). Otherwise confirm raises `LC503` → HTTP 503.
- **The Active Friends DB policy `enabled` defaults to `false`, and no migration turns it on** ([Friends/Active §4], AF:10). Unless production was flipped by hand, every Active Friends join returns 503 'Active Friends matching is paused.' (`AF503`).
- **The location catalogue (`location_private.places`) is empty unless someone publishes to it** via the NOLOGIN role `pebble_location_catalog_publisher`. Its effects:
  - Active Friends meeting places come from it, so no catalogue means no groups.
  - The unused `/search-locations/places` and `/resolve` routes need it.
  - Map selections (Google) do **not** need it.

---

## 1. HTTP API

### 1.0 Cross-cutting behaviour (applies to every route below)

**Mounting** (`api/index.ts:87`): `app.use('/api/matchmaking', boundedMatchingBodyError, createMatchmakingRouter(...))`.
- Body parser: `express.json()` with the default **100 kB** limit (`api/index.ts:39`).
- **Body-parser failures** (`entity.parse.failed`, `entity.too.large`, `encoding.unsupported`, `charset.unsupported`, `request.size.invalid`) → **400** `{"code":"invalid","error":"Invalid matching request body."}` with `Cache-Control: no-store` (`api/matching-body-errors.ts:5-11`).
- **Headers.** All `/api` responses carry `Cache-Control: private, no-store` (`api/index.ts:27-30`), and every sub-router overrides it to `no-store`.
- **CORS:** origins `https://localhost`, `capacitor://localhost` and `CORS_ORIGINS`; allowed headers `Authorization`, `Content-Type` and the onboarding header (`api/index.ts:32-37`).
- **Rate limits.** There is **no** `express-rate-limit` on `/api/matchmaking`. Throttling is:
  - the in-process Google limiter (§1.9);
  - SQL quotas: `LC429` (locations), `SR429` (reports), `CON04` (connection requests).

**Authentication middleware** (`api/matchmaking.ts:251-263`). It runs before every sub-router.
1. No transport configured → **503** `{"code":"unavailable","error":"Matching service is not configured."}`.
2. Bearer token from `Authorization: Bearer <token>` (case-insensitive scheme, regex `^Bearer (\S+)$`). A missing token, or one longer than 8192 chars → **401** `{"code":"auth","error":"Sign in with a valid session to use matching."}`.
3. `verify(token)` calls Supabase `auth.getUser` (`api/matchmaking.ts:140-144`):
   - Rejects anonymous users and non-UUID ids → 401 (same body).
   - A verification error with status ≥500 or no status throws → **503** `{"code":"provider","error":"Matching service failed. Please try again."}` (root error handler, `api/matchmaking.ts:421-425`).
4. Sets `actorId` (lower-case uuid from GoTrue) and an actor DB client that carries the user JWT. All actor RPCs run with `auth.uid() = actorId`, role `authenticated`.

Auth failures always use the root `{code, error}` body, even under sub-routers that otherwise use `{error}` only, because the middleware's `next(err)` reaches the root error handler.

**Rewrite requirement.** Replace GoTrue verification with the new auth (see `platform-auth.md`), but keep the same three outcomes: 401 body, 503 body, and the anonymous-user rejection.

**Error body formats differ by router.** The frontend parsers depend on this.

| Router | Error body | Frontend parser |
|---|---|---|
| root (`/queue`, `/status`, `/result`, `/events/*`, `/notifications*`) | `{code, error}`, code ∈ `auth\|invalid\|unavailable\|provider\|malformed` (`MatchingErrorSchema`, error ≤160 chars) | `src/features/matchmaking/client.ts:29-30` |
| `/dating-preferences`, `/friends-search-preferences` | `{code, error}`, code ∈ `auth\|invalid\|conflict\|unavailable\|provider\|malformed`. The client also requires the code↔status pairing auth=401, invalid=400, conflict=409, unavailable=503, provider=503, malformed=502 | `src/features/matchmaking/friends-preferences-client.ts:20-21`, `dating-aggregate-client.ts:62-63` |
| `/safety` | `{code, error}`, code ∈ `auth\|invalid\|conflict\|not_found\|rate_limited\|unavailable\|provider\|malformed` | `src/auth/authorizedRequest` |
| `/dating`, `/friends` | `{error}` plus optional `code` (only `request_limit`, `dating_setup_required` or `friends_setup_required`). The dating client parses with `.strict()`, so **no other keys are allowed** | `src/ui/matching-client.ts:86`, `src/features/matchmaking/dating-live-client.ts:14` |
| `/active-friends`, `/schedule` | `{error}` only | `src/ui/matching-client.ts:86` |
| `/search-locations` | `{error}` only (client strict schema `{error ≤200, code? ≤30}`) | `src/features/matchmaking/search-location-client.ts:14` |

**Common sub-router guards.** Each sub-router repeats:
- an actor/uuid check → 401 with the router's own message;
- **"any query string → 400"**. Exceptions: `GET /active-friends/groups/:id/messages?before=` and `GET /search-locations/places?q=`;
- **"non-empty body on GET → 400"**.

All 400 bodies use the router's format.

**Write–readback pattern.** Most writes call the mutating RPC, check that the returned value echoes the request, and then re-read with a separate GET RPC.
- An echo mismatch → **502**.
- A failed or changed readback → **503** "may already be saved". The exception is `/dating-preferences`, which returns 502 when the readback is malformed.
- The client treats 503 as "unknown outcome; reload before retrying".
- The rewrite may collapse this into one transaction, but it must return the readback value and keep the same failure statuses for the frontend paths that check them (they only inspect the status).

### 1.1 Endpoint table

**FE?** values:
- **used**: called by the shipped UI.
- **unused**: has a client method but no UI caller.
- **none**: no client method at all.

| # | Method & path (under `/api/matchmaking`) | Request schema (shared/) | 200 response schema | FE? |
|---|---|---|---|---|
| Q1 | `POST /queue` | `JoinQueueSchema` `{mode:'active'\|'downtime'}` | `QueueStatusSchema` | unused |
| Q2 | `DELETE /queue` | — | `QueueStatusSchema` | unused |
| Q3 | `GET /status` | — | `QueueStatusSchema` | unused |
| Q4 | `GET /result` | — | `MatchResultSchema` | unused |
| N1 | `GET /notifications` | — (`{}` or no body) | `MatchingNotificationsSchema` | used |
| N2 | `POST /notifications/:id/read` | `{}` | `MatchingNotificationsSchema` | used |
| E1 | `GET /events/:listingId/group-queue` | — | `EventGroupQueueSchema` | used |
| E2 | `POST /events/:listingId/group-queue` | `{}` | `EventGroupQueueSchema` | used |
| E3 | `DELETE /events/:listingId/group-queue` | — | `EventGroupQueueSchema` | used |
| E4 | `GET /events/:listingId/status` | — | `ListingMatchmakingStatusSchema` | unused |
| E5 | `POST /events/:listingId/interest` | `{}` | `ListingMatchmakingStatusSchema` | unused |
| E6 | `DELETE /events/:listingId/interest` | — | `ListingMatchmakingStatusSchema` | unused |
| E7 | `GET /events/:listingId/matches` | — | `EventCompatibilityResponseSchema` | unused |
| F1 | `GET /friends-search-preferences` | — | `FriendsSearchPreferencesSchema` | used |
| F2 | `PUT /friends-search-preferences` | `SaveFriendsSearchPreferencesSchema` | `FriendsSearchPreferencesSchema` | used |
| F3 | `GET /friends-search-preferences/runtime` | — | `FriendsRuntimeSchema` | unused |
| F4 | `POST /friends/recommendations` | `FriendsBatchRequestSchema` | `FriendsBatchResponseSchema` | used |
| F5 | `GET /friends/status` | — | `FriendsDiscoveryStatusSchema` | used |
| F6 | `GET /friends/setup` | — | `MatchingSetupStatusSchema` | used |
| F7 | `POST /friends/start` | `{}` | `FriendsDiscoveryStatusSchema` | used |
| F8 | `GET /friends/scoring-settings` | — | `MatchingScoringSettingsResponseSchema` | none |
| F9 | `PUT /friends/scoring-settings` | `SaveMatchingScoringSettingsSchema` | same | none |
| F10 | `POST /friends/requests/:target` | `{}` | `ConnectionStateSchema` | used |
| F11 | `POST /friends/requests/:target/accept` | `{}` | `ConnectionStateSchema` | used |
| S1 | `GET /schedule` | — | `MatchingScoringSettingsResponseSchema` | used |
| S2 | `PUT /schedule` | `SaveMatchingScoringSettingsSchema` | same | used |
| D1 | `GET /dating-preferences` | — | `DatingAggregateSchema` | used |
| D2 | `PUT /dating-preferences` | `SaveDatingAggregateSchema` | `DatingAggregateSchema` | used |
| D3 | `GET /dating/status` | — | `DatingRuntimeSchema` | used |
| D4 | `PUT /dating/enabled` | `DatingEnableSchema` | `DatingRuntimeSchema` | used |
| D5 | `POST /dating/candidate` | `DatingCandidateRequestSchema` | `DatingCandidateResultSchema` | unused |
| D6 | `POST /dating/recommendations` | `DatingBatchRequestSchema` | `DatingBatchResponseSchema` | used |
| D7 | `GET /dating/scoring-settings` | — | `DatingScoringSettingsResponseSchema` | unused |
| D8 | `PUT /dating/scoring-settings` | `SaveDatingScoringSettingsSchema` | same | unused |
| D9 | `POST /dating/requests/:target` | `{}` | `ConnectionStateSchema` | used |
| A1 | `GET /active-friends/status` | — | `ActiveStatusSchema` | used |
| A2 | `POST /active-friends/check` | `{}` | `ActiveStatusSchema` | used |
| A3 | `POST /active-friends/queue` | `ActiveQueueInputSchema` | `ActiveStatusSchema` | used |
| A4 | `DELETE /active-friends/queue` | `ActiveRequestSchema` (body on DELETE) | `ActiveStatusSchema` | used |
| A5 | `POST /active-friends/proposals/:id/accept` | `ActiveRequestSchema` | `ActiveStatusSchema` | used |
| A6 | `POST /active-friends/proposals/:id/decline` | `ActiveRequestSchema` | `ActiveStatusSchema` | used |
| A7 | `POST /active-friends/proposals/:id/smaller` | `ActiveSmallerRosterSchema` | `ActiveStatusSchema` | used |
| A8 | `GET /active-friends/groups` | — | `ActiveGroupsSchema` | used |
| A9 | `GET /active-friends/groups/:id` | — | `ActiveGroupSchema` | used |
| A10 | `POST /active-friends/groups/:id/ready` | `ActiveReadySchema` | `ActiveStatusSchema` | used |
| A11 | `POST /active-friends/groups/:id/cancel-growth` | `ActiveRequestSchema` | `ActiveStatusSchema` | used |
| A12 | `POST /active-friends/groups/:id/leave` | `ActiveRequestSchema` | `ActiveStatusSchema` | used |
| A13 | `POST /active-friends/groups/:id/rename` | `ActiveRenameSchema` | `ActiveStatusSchema` | used |
| A14 | `GET /active-friends/groups/:id/messages[?before=n]` | — | `ActiveHistorySchema` | used |
| A15 | `POST /active-friends/groups/:id/messages` | `SendMessageSchema` (messaging) | `MessageSchema` | used |
| A16 | `POST /active-friends/groups/:id/read` | `MarkReadSchema` | `ReadStateSchema` | used |
| L1 | `GET /search-locations/map/config` | — | `MapConfigSchema` | used |
| L2 | `POST /search-locations/map/suggestions` | `MapSuggestionsRequestSchema` | `MapSuggestionsSchema` | used |
| L3 | `POST /search-locations/map/preview` | `MapPreviewRequestSchema` | `MapPreviewSchema` | used |
| L4 | `POST /search-locations/map/confirm` | `{mode, ticket: MapTicketSchema}` | `SearchLocationReceiptSchema` | used |
| L5 | `GET /search-locations/map/:mode/:referenceId` | — | `MapSelectionSchema` | used |
| L6 | `GET /search-locations/places?q=` | — | `SearchPlacesSchema` | unused |
| L7 | `POST /search-locations/resolve` | `ResolveSearchAreaSchema` | `SearchLocationReceiptSchema` | unused |
| L8 | `POST /search-locations/browser` | `BrowserSearchLocationSchema` | `SearchLocationReceiptSchema` | unused |
| L9 | `GET /search-locations/:mode/:referenceId` | — | `SearchLocationReceiptSchema` | used |
| X1 | `GET /safety/blocks` | — | `OwnerBlocklistSchema` | used |
| X2 | `GET /safety/blocks/:targetId` | — | `OwnerBlockStateSchema` | used |
| X3 | `PUT /safety/blocks/:targetId` | no body | `OwnerBlockStateSchema` | used |
| X4 | `DELETE /safety/blocks/:targetId` | no body | `OwnerBlockStateSchema` | used |
| X5 | `POST /safety/reports` | `SubmitSafetyReportSchema` | `SafetyReportReceiptSchema` | used |
| X6 | `GET /safety/reports/:requestId` | — | `SafetyReportReceiptSchema` | used |

Notes on usage:
- "unused" rows are still part of the public API surface. Tests (`tests/unit/*-api.test.ts`, `tests/integration/offline/*-api.ts`) exercise them. Keep them, or decide explicitly to drop them (§5.3).
- `src/features/matchmaking/useMatchmaking.ts` (the legacy queue hook) is defined but imported nowhere.
- `matchmakingClient` is still used for `account`, events group-queue and notifications.

### 1.2 Root router: legacy queue, notifications, event group queue, event compatibility

Error mapping, `unwrap` at `api/matchmaking.ts:229-243`:

| SQLSTATE | HTTP | Body |
|---|---|---|
| PGRST301/302/303, 28000 | 401 | auth |
| PGRST202, 42883 | 503 | unavailable |
| 23505 | 400 | invalid ('username taken'; account routes only) |
| 22023, 23514 | 400 | invalid |
| AQ409 | 409 | unavailable 'Save Friends filters and choose a current search location…' |
| AQ503 | 503 | unavailable 'Downtime results are not available yet…' |
| PF409 | 409 | unavailable 'Complete your profile and enable discovery…' |
| PT404 | 404 | unavailable 'This event is no longer available.' |
| PT409 | 409 | unavailable 'Event matching prerequisites are not met…' |
| anything else | 503 | provider |

Response-validation failure → 502 malformed. Exact messages are at `api/matchmaking.ts:231-240`.

**Q1 `POST /queue`** (`api/matchmaking.ts:297-302`)
- Body `JoinQueueSchema`; otherwise 400 'Invalid matching mode or request fields.'
- Calls `join_queue(qtype)` with `active`→`matchmaking` and `downtime`→`downtime`.
- Then reads `get_queue_status`. `my_queue='dating'` → 409; otherwise returns `{mode: 'active'|'downtime'|null}` (`:292-296`).
- Errors: PF409 and AQ409 → 409. Semantics: §2.17.

**Q2 `DELETE /queue`**: `leave_queue()`, then the status. Body is ignored (not validated).

**Q3 `GET /status`**: the status as above.

**Q4 `GET /result`** (`:308-319`)
- No mode → 409 'Join a queue before checking for a match.'
- Otherwise `get_queue_match()`; the row's `queue_kind` must agree with the mode, else 502.
- Maps the row to `{candidate:{id, name, avatar, interests, mode, overlap, meetup}}` or `{candidate:null}`:
  - `overlap`: 0 → `none`, <120 → `some`, otherwise `extended`.
  - `meetup` is null when `event_id` is null.
- Downtime raises AQ503 → 503.

**N1 `GET /notifications`** (`:392-395`)
- Any query, or a body other than `{}`, → 400 'Unexpected notification request fields.'
- Returns `get_matching_notifications()` (§2.18).
- Schema refinements: `unreadCount` = number of items with `readAt === null`; ids are unique; at most 200 items.
- Frontend: `src/features/matchmaking/client.ts:61` ← `src/ui/Activity.tsx:32`.

**N2 `POST /notifications/:id/read`** (`:396-400`)
- `:id` must be a uuid, else 400 'Invalid notification ID.'
- Body must be `{}` or absent.
- Calls `mark_matching_notification_read(id)` and returns the feed.
- Unknown, foreign or stale ids are a silent no-op that still returns 200 with the feed.
- Frontend: `client.ts:62` ← `src/ui/Activity.tsx:167,178`.

**E1–E3 group queue** (`:376-390`)
- `listingId(request)` (`:357-363`): `:listingId` must be a uuid, there must be no query, and the body must be `{}` or absent. Otherwise 400 'Use a valid listing ID without extra request fields.'
- **E2 (join)** first requires a saved legacy matching profile (`get_matchmaking_profile` not null) → otherwise 409 'Save a matching profile before joining or checking event matching.' (`:364-368`). Then `join_event_group_queue`.
- **E3**: `leave_event_group_queue`.
- **E1**: `get_event_group_queue`.
- Response: `{state:'idle'|'waiting'|'proposal', proposal:null|{id, eventId, members:[{id,name,avatar}] (2–4)}}`. If a proposal is present, its `eventId` must equal the path id and the actor must be a member, else 502 (`:369-375`).
- SQL errors: PT404 (not an event) → 404; PT409 (event not active/rescheduled, already started, or `profile_valid` fails) → 409.
- Semantics are in EGQ:217-266. The proposal matcher is the event-group worker; see `social-events.md`.
- Frontend: `client.ts:58-60` ← `src/mobile/EventGroup.tsx:23,99-100,116`.

**E4–E7 event compatibility** (`:402-420`; no UI caller)
- Wrap `get_listing_matchmaking_status`, `express_listing_matchmaking_interest`, `withdraw_listing_matchmaking_interest` and `get_listing_event_matches` (`20261009040000_listing_matchmaking_bridge.sql`).
- **E5 / E7** also require a saved profile.
- **E7** further requires `available && isInterested`, else 409. It returns `{candidates:[{id,name,avatar,interests}]}` in SQL rank order.
- Status is `{isInterested, available}`. `available` = listing status ∈ {active, rescheduled} ∧ `starts_at > now()`.
- Interest is recorded in legacy `public.event_interest` through a lazily created `meetups` row and a `listing_matchmaking_links` row.

### 1.3 `/friends-search-preferences` (`api/friends-search-preferences.ts`)

Error mapping (`:12-25`):

| SQLSTATE | HTTP | code |
|---|---|---|
| PGRST30x, 28000 | 401 | auth |
| FP409 | 409 | conflict |
| LC409 | **400** | invalid 'Your search location expired or changed…' |
| 22023, 23514, 22P05, 22021 | 400 | invalid |
| PGRST202, 42883, 42P01, 42501, 25001 | 503 | unavailable |
| other | 503 | provider |

An invalid shape → 502 malformed.

**F1 `GET /`** (`:45-50`) → `get_friends_search_preferences()` → `{revision, preferences|null}`. `revision=0` ⇔ `preferences=null`.
- Frontend: `src/features/matchmaking/friends-preferences-client.ts:15` (read) ← `useFriendsPreferences.ts:30,65`, `src/ui/Discover.tsx:315`.

**F2 `PUT /`** (`:51-59`)
- Body `SaveFriendsSearchPreferencesSchema` `{expectedRevision, preferences, deferDiscovery?: true}`. `preferences` = `{ageMin 18–99, ageMax 18–99 (min≤max), radiusMiles int 1–100, goals ≤20 unique labels, searchArea}`.
- Calls `save_friends_search_preferences`.
- Echo check: `revision === expectedRevision+1` and `sameFriendsPreferences` → otherwise 502. There is **no** readback GET; the client does its own.
- The frontend always sends `deferDiscovery:true` (`friends-preferences-client.ts:35`).
- Semantics: §2.11. Frontend: `useFriendsPreferences.ts:63`.

**F3 `GET /runtime`** (`:35-44`)
- `get_friends_runtime()` → `{available:true, policy:'nearby-first-v1', canJoin}`.
- An RPC error → 401 (28000) or 503 'unavailable'.
- No UI caller (`src/features/matchmaking/friends-runtime-client.ts:6` is not imported).

### 1.4 `/friends` (`api/friends-discovery.ts`)

**Middleware** (`:28-34`): any query → 400. If the scoring transport is null, every path **except `/setup`** → 503 'Friends discovery is not configured.'

Error mapping (`:11-20`):

| SQLSTATE | HTTP | Body / message |
|---|---|---|
| 28000, PGRST30x | 401 | |
| FR409, DA409 | 409 | 'Friends settings or connection state changed…' |
| CON04 | **429** | `{error:'Daily request limit reached (10 per 24 hours). Try again later.', code:'request_limit'}` |
| 22023, 23514 | 400 | |
| 42501 | 403 | 'This Friends connection is unavailable.' |
| other | 503 | |

Bad response shape → 502. `FriendsEligibilityError` (pool or projection raised FR409) → **409** `{error:'Friends discovery requires an eligible adult profile…', code:'friends_setup_required'}` (`:96-100`).

**F4 `POST /recommendations`** (`:35-41`)
- Body `FriendsBatchRequestSchema` `{excludedIds: ≤200 distinct uuids (lower-cased), limit 1–10 default 10}`. Otherwise 400 'Use up to 200 distinct excluded profiles and a batch size of 1–10.'
- Algorithm: §2.5.2.
- Response `{candidates: FriendsDiscoveryCandidate[] (≤10, unique ids), algorithmVersion:'friends-rules-v1'}`.
- Each candidate: `{id, name, age, city, bio, avatar, photoRevision, interests, areaDistanceMiles, details?, sharedAvailability?}`.
- Frontend: `src/ui/matching-client.ts:39` ← `src/ui/useDiscoveryDeck.ts`.

**F5 `GET /status`** (`:42-47`)
- `get_friends_discovery_status()` → `{available:true, eligible, reason}`, with `eligible ⇔ reason===null`.
- Frontend: `matching-client.ts:38` ← `src/ui/MatchingSetup.tsx:55,59`, `src/ui/Discover.tsx:267,321`, `src/ui/Preferences.tsx:154`.

**F6 `GET /setup`** (`:48-53`)
- `get_progressive_matching_setup()` → `{profileReady, friendsAreaReady, groupScheduleReady}`. Works without scoring.
- Frontend: `matching-client.ts:36` ← `MatchingSetup.tsx:61,108,201`, `src/ui/useMatchingSetupStatus.ts:8`, `Preferences.tsx:155`.

**F7 `POST /start`** (`:54-61`)
- Body must be `{}`. Calls `start_friends_discovery()`; FR409 → 409.
- If the returned status has `!eligible` → 409 'Review your Friends setup and try again.'
- Frontend: `matching-client.ts:37` ← `MatchingSetup.tsx:58`.

**F8/F9 `/scoring-settings`** (`:62-80`): same contract as S1/S2 below, with error messages from this router. No client method.

**F10 `POST /requests/:target`** and **F11 `POST /requests/:target/accept`** (`:81-95`)
- `:target` must be a uuid (lower-cased), not the actor; body must be `{}`. Otherwise 400 'Choose another Friends profile without extra fields.'
- Calls `friends_discovery_connection(target, action)`.
- Echo check: accept must return `connected`; request must return `sent` or `connected`. Otherwise 502.
- Readback: `social_connection(target,'get')` must match status and conversationId, else 503 'Your Friends action may already be saved…'.
- Response `ConnectionStateSchema` `{status, conversationId}`.
- Frontend: `matching-client.ts:41-42` ← `useDiscoveryDeck.ts:87`, `src/ui/Discover.tsx:69,74`, `src/ui/request-actions.ts:7-8`.

### 1.5 `/schedule` (`api/matching-schedule.ts`)

**Errors** (`:7-14`): DA409 → 409; 22023 → 400; anything else → 503. All use the single message 'Schedule settings could not be confirmed. Reload before trying again.' Bad shape → 502.

**S1 `GET /`** → `get_matching_scoring_settings()` → `{timeZone: IANA|null, showAvailability, revision}`.
- Frontend: `matching-client.ts:43` ← `src/ui/MatchingSchedule.tsx:30`, `MatchingSetup.tsx:198`.

**S2 `PUT /`** (`:27-35`)
- Body `{expectedRevision, timeZone, showAvailability}`. `timeZone` must be `'UTC'`, or contain `/` and be accepted by `Intl.DateTimeFormat`.
- Echo: `revision === expected+1`, and the same zone and flag → otherwise 502.
- Readback must be JSON-identical, else 503.
- Frontend: `matching-client.ts:44` ← `MatchingSchedule.tsx:47`.
- Semantics: §2.14 (`save_matching_scoring_settings`).

### 1.6 `/dating-preferences` (`api/dating.ts`)

Error mapping (`:10-23`):

| SQLSTATE | HTTP | code |
|---|---|---|
| PGRST30x, 28000 | 401 | auth |
| DA409 | 409 | conflict |
| LC409 | **400** | invalid |
| 22023, 23514, 22P05, 22021 | 400 | invalid |
| PGRST202, 42883, 42P01, 42501, 25001 | 503 | unavailable |
| other | 503 | provider |

Bad shape → 502 malformed. The actor id is checked with `z.uuid().length(36)` (`:30`).

**D1 `GET /`** → `get_dating_preferences()` → `DatingAggregateSchema`. The schema's refinements must hold, e.g. `effectiveEnabled === datingEffectiveEnabled(...)` and revisions 0 together.
- Frontend: `src/features/matchmaking/dating-aggregate-client.ts:15` ← `useDatingPreferences.ts:29,70`.

**D2 `PUT /`** (`:40-59`)
- Body `SaveDatingAggregateSchema`. `profile.enabled=true` requires `search.searchArea.resolvedLocationRef`.
- Echo: both revisions = expected+1, and same profile and search → otherwise 502.
- Readback via GET:
  - a mismatch, or a malformed readback → **502** malformed;
  - any other readback error → **503** provider 'Dating readback could not be confirmed. Changes may already be saved…'.
- The frontend only ever saves `enabled:false` drafts (`dating-aggregate-client.ts:79`). Frontend: `useDatingPreferences.ts:68`.

### 1.7 `/dating` (`api/dating-live.ts`)

Error mapping (`:12-22`):

| SQLSTATE | HTTP | Body |
|---|---|---|
| 28000, PGRST30x | 401 | |
| DA409 | 409 | |
| CON04 | **429** | `code:'request_limit'` |
| DL409 | 409 | `{error:'Dating is unavailable for this selection…', code:'dating_setup_required'}` |
| 22023, 23514 | 400 | |
| 42501 | 403 | 'This connection is unavailable.' |
| other | 503 | 'Real Dating could not be confirmed. Reload before retrying.' |

`DatingEligibilityError` → 409 `code:'dating_setup_required'` (`:81`). LC409 → 503, the generic default; note this differs from `/dating-preferences`.

**D3 `GET /status`** → `get_dating_runtime()` → `{available:true, aggregate, canStart, globalDiscovery, datingDiscovery}`.
- Frontend: `dating-live-client.ts:19` ← `MatchingSetup.tsx:130`, `Discover.tsx:282,316,322`.

**D4 `PUT /enabled`** (`:31-38`)
- Body `{expectedProfileRevision, expectedSearchRevision, enabled}`. Calls `set_dating_enabled`.
- Echo: `enabled` matches and both revisions = expected+1, else 502.
- Readback via `get_dating_runtime`, comparing revisions, profile and search. Any failure → 503 'Dating participation may already be saved…'.
- The client repeats this readback itself (`dating-live-client.ts:25-30`).
- Frontend: `MatchingSetup.tsx:69`, `Discover.tsx:285`, `Preferences.tsx:325`.

**D5 `POST /candidate`** (`:39-48`; no UI caller)
- Body `{excludedIds ≤50 distinct uuids}`.
- With scoring configured: `rankedDatingCandidate` (§2.5.3). Otherwise `find_dating_candidate`.
- A returned id equal to the actor or an excluded id → 502.

**D6 `POST /recommendations`** (`:49-55`)
- Body `{excludedIds ≤50 distinct uuids, limit 1–10 default 10}`. Needs scoring, else 503 'Dating recommendations are unavailable.'
- Response `{candidates: DatingCandidate[] ≤10, algorithmVersion:'dating-rules-v1'}`. A candidate is a Friends candidate plus `heightInches, gender, sexuality, intent, style`.
- Frontend: `matching-client.ts:40` ← `useDiscoveryDeck.ts`.

**D7/D8 `/scoring-settings`** (`:56-71`): the same RPCs as S1/S2, via the `get/save_dating_scoring_settings` wrappers. Client methods exist at `dating-live-client.ts:21-22`, but there is no UI caller.

**D9 `POST /requests/:target`** (`:72-80`)
- uuid, not self, body `{}`. Calls `request_dating_connection`.
- Status must be `sent` or `connected`, else 502. Readback via `social_connection(get)`, else 503.
- Frontend: `matching-client.ts:41` (`connect('Dating')`) ← `useDiscoveryDeck.ts:87`, `request-actions.ts:7`; `dating-live-client.ts:24` ← `Discover.tsx:71`.

### 1.8 `/active-friends` (`api/active-friends.ts`)

**Middleware** (`:32-40`)
- The actor must be a uuid.
- `startsMatching` = `POST /queue`, `POST /check`, `POST /proposals/*/accept|smaller`, or a `POST …/ready` whose body is not `{ready:false}`. With no worker configured, these → 503 'Active Friends matching is not configured.'
- Any query, except on `…/messages`, → 400.

Error mapping (`:16-29`):

| SQLSTATE | HTTP | Message |
|---|---|---|
| 28000, PGRST30x | 401 | |
| 42501 | 403 | 'This group or proposal is unavailable.' |
| AF409 | 409 | 'The queue or roster changed…' |
| AF503 | 503 | 'Active Friends matching is paused.' |
| 22023, 23514, 22P02 | 400 | |
| other | 503 | '…changes may already be saved.' |

Invalid input → 400 'Check active matching fields.'; invalid output → 502.

**Status.** `enabled` in every status response = `!!worker && db.enabled` (`:41-44`).

**`command()`** (`:45-53`): runs `active_friends_command`. If the result is `queued` and the action is `join` or `ready`, it then runs **one inline matching cycle** (§3.1) and returns a fresh status.

| Route | Lines | Behaviour |
|---|---|---|
| A1 `GET /status` | `:54` | `get_active_friends_status()`. Can mutate state: it expires or cancels stale proposals (§2.4). |
| A2 `POST /check` | `:55` | Body `{}`. Runs one cycle, then status. |
| A3 `POST /queue` | `:56-59` | `ActiveQueueInputSchema` `{requestId, preferredNewFriends 1–8, minimumGroupSize 2–9 (default 2), maximumGroupSize? 2–9 (default preferredNewFriends+1), allowExistingGroups (default false)}`, refined so min ≤ preferred+1 ≤ max. Command `{action:'join', requestId, data:{preferredNewFriends, minimumGroupSize, maximumGroupSize, allowExistingGroups}}`. |
| A4 `DELETE /queue` | `:60-63` | Body `{requestId}` → `cancel`. |
| A5–A7 | `:64-68` | `:proposalId` uuid. accept/decline take `{requestId}`; smaller takes `{requestId, memberIds: 2–9 distinct uuids}`. |
| A8 / A9 | `:69-73` | `get_active_friends_groups()` / `get_active_friends_group(id)`. |
| A10–A13 | `:74-78` | `:groupId` uuid. ready `{requestId, ready:boolean}`; rename `{requestId, name 1–80 trimmed}`; others `{requestId}`. |
| A14 | `:79-84` | Optional `?before=` int 1..2^53−1 (other query keys → 400) → `active_friends_history(group, before\|null)` → `{messages ≤100, nextCursor}`. |
| A15 | `:85-88` | `SendMessageSchema` `{body trimmed 1–2000, clientRequestId uuid}` → `active_friends_send(group, body, clientRequestId)` → `MessageSchema`. |
| A16 | `:89-93` | `{seq}` (safe int) → `active_friends_read` → `{lastReadSeq}`. |

Frontend:
- `src/ui/matching-client.ts:45-57`.
- Callers: `src/ui/ActiveFriends.tsx:29,38,69,86`; `src/ui/Messages.tsx:77,215,224,290,313`; `src/data/navigation.ts:15`.
- The client generates `requestId = crypto.randomUUID()` per command (`matching-client.ts:47`). It refreshes when `proposal.expiresAt` passes (`ActiveFriends.tsx:34`) and polls `check` manually (`:51`).

### 1.9 `/search-locations` (`api/search-locations.ts`, `api/google-search-locations.ts`)

**Middleware** (`:44`): a uuid actor, else 401 'Sign in to choose a search location.'

Error mapping (`:11-27`):

| SQLSTATE | HTTP |
|---|---|
| 28000 | 401 |
| 22023, 22021, 22P05, 22003 | 400 |
| LC429 | 429 'Location lookup limit reached. Try again later.' |
| LC403 | 403 |
| LC409 | 409 |
| PT404 | 404 |
| other, incl. LC503 | 503 |

Bad shape → 502. `MapLocationFailure` carries its own status (`:116`).

**In-process Google limiter** (`reserve`, `:28-43`). It is applied **only to L2 and L3**.
- With no provider → 503 'Map search is not configured yet.'
- **Global daily cap:** `GOOGLE_MAPS_REQUESTS_PER_DAY` (default 2000; env range 1–100000), reset when the UTC date changes → 429 'Location search has reached its daily limit…'.
- **Per user:** 60 requests per fixed 60 s window that starts at the first request. At most 10 000 users are tracked at once; a new user beyond that → 429 'Too many location requests…'.
- State is per process: it is not shared across instances and resets on restart.

| Route | Lines | Contract |
|---|---|---|
| L1 `GET /map/config` | `:46-49` | `{available: provider configured}`. Any query → 400. |
| L2 `POST /map/suggestions` | `:50-54` | `{mode, sessionToken: uuid, input: trimmed 2–120}` → `{suggestions:[{placeId, label}] ≤10}`. Uses Google Places Autocomplete (§2.10.1). |
| L3 `POST /map/preview` | `:55-64` | `{kind:'place', mode, placeId, sessionToken}` or `{kind:'pin', mode, center:{latitude, longitude}, deviceAssisted?=false}`. If `pin && deviceAssisted`, it reads `get_account` and requires `settings.location === true`, else **403** 'Enable location access in Profile → Discovery…'. Returns `{center, areaLabel, ticket:{payload, signature}, expiresAt}`. |
| L4 `POST /map/confirm` | `:65-76` | `{mode, ticket}`. **First, in the API:** `JSON.parse(ticket.payload)` must succeed (else 400 'Invalid location confirmation.') and `claims.actorId === actorId && claims.mode === mode` (else 400 'This selection belongs to another account or mode.'). Then `confirm_map_search_location(ticket)`. The receipt must be the same mode with `source:'temporary'` and `method:'selected-area'` (else 502); `!usable` → 409. |
| L5 `GET /map/:mode/:referenceId` | `:77-82` | `get_search_location_map` → `{center, areaLabel, usable:true}`. An expired selection is LC409 → 409. |
| L6 `GET /places?q=` | `:83-89` | `q` is a `FriendsLabelSchema` string; no other query keys → `search_location_places`. |
| L7 `POST /resolve` | `:90-98` | `ResolveSearchAreaSchema` `{requestId, mode, source, placeId}` → `resolve_search_area`. The receipt's mode and source must echo (else 502); `!usable` → 409. |
| L8 `POST /browser` | `:99-107` | `BrowserSearchLocationSchema` (accuracy ≤1000, consent true) → `issue_browser_search_location`. Echo must be `temporary` / `device-reported` (else 502); `!usable` → 409. |
| L9 `GET /:mode/:referenceId` | `:108-115` | The id is lower-cased → `get_search_location_receipt`. The receipt must echo mode and id (else 502). |

- `SearchLocationReceipt` = `{id, mode, source, areaLabel, method, expiresAt, usable}`.
- Route order matters: `/map/config` and `/map/:mode/:ref` are declared before `/:mode/:referenceId`.
- Frontend:
  - `src/features/matchmaking/search-location-client.ts:20,34-38,45-46`.
  - Callers: `src/ui/SearchAreaPicker.tsx:55,58,72,105,141`.
  - `confirmMap` re-reads L9 and requires `expiresAt`, label, method and source to be identical (`search-location-client.ts:38-43`).

### 1.10 `/safety` (`api/safety.ts`)

**Middleware** (`:46-51`): the actor must pass `SafetyIdSchema`, else 401 `{code:'auth'}`. Any query → 400.

Error mapping (`:9-24`):

| SQLSTATE | HTTP | code |
|---|---|---|
| 28000, PGRST30x | 401 | auth |
| 22023, 23514, 23503, 22P05, 22021 | 400 | invalid |
| SR409 | 409 | conflict |
| SR429 | 429 | rate_limited 'Report intake limit reached. Try again later with the same request ID.' |
| PT404 | 404 | not_found |
| PT503, PGRST202, 42883, 42P01, 42501, 25001 | 503 | unavailable |
| other | 503 | provider |

Bad shape → 502 malformed.

- **`id()`** (`:28-32`): `:targetId` must be a 36-char uuid, lower-cased, and not equal to the actor → else 400.
- **`noBody`**: the body must be `{}` or absent.

| Route | Lines | Contract |
|---|---|---|
| X1 `GET /blocks` | `:52-57` | `get_owner_blocklist()` → `{enforcement:'contact-mutations-only', blocks:[{targetId, displayName:null, blockedAt\|null}]}` (unique targets). |
| X2 `GET /blocks/:targetId` | `:58-65` | `get_owner_block_state` → `{targetId, outgoingBlocked, enforcement}`. The `targetId` echo must match, else 502. |
| X3 `PUT` / X4 `DELETE /blocks/:targetId` | `:66-75` | `block_owner_target` / `unblock_owner_target`. Echo `outgoingBlocked === (PUT)`, else 502. Then reconcile through X2: any error or mismatch → **503** provider 'Safety change could not be confirmed. Changes may already be saved…'. |
| X5 `POST /reports` | `:76-84` | `SubmitSafetyReportSchema` `{requestId, targetId (≠ actor), reason ∈ 5 enums, context ≤1000 code points, no NUL or lone surrogates}` → `submit_safety_report`. The receipt must echo `requestId` and `targetId` (else 502). Then reconcile via `get_owner_safety_report` with `id`, `requestId`, `targetId` and `receivedAt` identical (else 503). |
| X6 `GET /reports/:requestId` | `:85-92` | `get_owner_safety_report` → receipt; PT404 → 404. |

Frontend:
- `src/features/account/safety-client.ts:11-43`.
- Callers: `src/ui/Safety.tsx:27,76,115,161,181,223`.
- The client repeats block readback itself (`safety-client.ts:22-35`).

---

## 2. Algorithms and business rules

### 2.1 Shared predicates: discovery admission and eligibility [Safety §4, Friends/Active §1]

- **`discovery_allowed(p)`** (`:135-145`) requires:
  - `profiles.is_active`.
  - `auth.users`: `is_anonymous=false`, `deleted_at` null, and `banned_until` null or in the past.
  - `detailed_settings_masters(account_settings.settings)->>'discoverable'='true'`. The settings value must be an object with exactly the 4 boolean keys `notifications`, `availability`, `discoverable`, `location` (P:386-394).
  - `dating_adult_on(birthdate, NY campus date)`, i.e. age ≥18 (P:1460-1469).
  - username 1-80 characters and display_name 1-120 characters, each with a non-empty `profile_language_key`.
  - bio at most 1000 characters.
- **`matching_profile_ready(p)`** (`:129-133`): at least one valid interest (1-120 characters) **and** a `photo_private.photos` row with non-null `jpeg`.
- **`friends_discovery_enabled`** = `discovery_allowed` AND `coalesce(detailed_settings.friendsDiscovery, true)` (`:147-151`).
- **`dating_discovery_enabled`** = `coalesce(datingDiscovery, true)` alone. It does **not** include `discovery_allowed` (`:153-156`).
- **`legacy_discoverable`** (`:158-174`) is the old strict rule:
  - Active, non-anonymous user with the discoverable master on.
  - Birthdate at least 18 years ago.
  - Location city present.
  - 3-30 interests.
  - 1-56 non-overlapping availability windows.
  - 1-20 intents.
  - distance in {Nearby, 5 miles, 10 miles} and group in {One-on-one, Small groups, Either}.
  - It does **not** check banned or deleted.
- **`discoverable`** = `legacy_discoverable` OR (`discovery_allowed` AND `matching_profile_ready` AND ((`friends_discovery_enabled` AND `friends_search_preferences.setup_started`) OR (`dating_discovery_enabled` AND `dating_owner_aggregates.profile.enabled='true'`))) (`:178-188`).
- **`friends_discoverable`** = `friends_discovery_enabled` AND (`legacy_discoverable` OR (`matching_profile_ready` AND `setup_started`)) (`:190-196`).
- **`friends_private.eligible`** = `friends_discovery_enabled` AND `matching_profile_ready` AND `setup_started` AND `search_area_ready` (`:217-223`). `search_area_ready` (`:198-215`) checks non-anonymous/deleted/banned, age 18-99, a valid preferences object, and an unexpired location proof.
- **`dating_private.eligible`** (`:343-348`): `discovery_allowed`, `dating_discovery_enabled`, `matching_profile_ready`, a valid and complete dating profile, adult, a valid search, and a usable location.
- **`get_friends_discovery_status`** (`:225-244`) returns `{available: true, eligible, reason}`, where `reason` is one of `profile|age|discovery_off|preferences|location|null`. **`start_friends_discovery`** raises FR409 when the user is not ready.
- **Legacy queue admission** (P:977-987): `queue_type` must be `matchmaking` or `downtime` and owned by the actor. It raises **PF409** unless the user is `discoverable` (and, for `matchmaking`, `friends_discoverable`).

Additional precise definitions [Friends/Active §1]:

Common conventions:
- **Actor RPCs** take identity from `safety_private.actor()` (`auth.uid()`). With no user they raise `28000` (PP:2112). Exception: the notification RPCs use `event_group_private.actor()`, which also raises `28000`.
- **Service RPCs** check `auth.role() is distinct from 'service_role'` and raise `42501`.
- **`25001`** ("READ COMMITTED required") is raised by every RPC that checks `transaction_isolation`.

- **`social_private.discovery_allowed(p)`** (PO:135)
  - Profile is active, an `account_settings` row exists, and `detailed_settings_masters(settings)->>'discoverable'='true'`. That needs an exact 4-key boolean object (PP:386).
  - User is not anonymous, deleted or banned (`banned_until<=statement_timestamp()`).
  - `dating_adult_on(birthdate, NY date)` holds, meaning 18 or older with no upper bound (PP:1463).
  - `username` is 1–80 chars and `display_name` 1–120 chars, both with a non-empty `profile_language_key`; bio is ≤1000.
- **`friends_discovery_enabled(p)`** = `discovery_allowed` ∧ `coalesce(detailed_settings.settings->>'friendsDiscovery', true)` (PO:147). Friends discovery is opt-out.
- **`matching_profile_ready(p)`** (PO:129): at least one `user_interests` row of 1–120 chars with a non-empty language key, ∧ a `photo_private.photos` row with `jpeg is not null`.
- **`friends_private.search_area_ready(p)`** (PO:198):
  - The user's `friends_search_preferences` points, via `searchArea.resolvedLocationRef`, at a `friends_search_location_refs` row they own, and a `location_private.assertions` row (mode 'friends', same id, `actor_id`) exists.
  - User is not anonymous, deleted or banned; age is 18–99 by `extract(year from age(NY date, birthdate))`.
  - `valid_friends_search_preferences` passes (PP:1245): exactly 5 keys; ageMin/ageMax are integers 18–99 with min≤max; radiusMiles is an integer 1–100; goals is ≤20 unique strings of ≤120 chars; searchArea is `{source:'home', resolvedLocationRef}` or `{source:'temporary', areaLabel, resolvedLocationRef}`.
  - `proof.expires_at > clock_timestamp()`. If `method='geocoded-area'`, the place must be enabled with `verified_until > now`.
  - `location_private.usable('friends', ref, p, source, home ? profiles.location_city : areaLabel)` holds. Final definition is at 20261030000000_google_search_locations.sql:30.
- **`friends_private.eligible(p)`** (PO:217) = `friends_discovery_enabled` ∧ `matching_profile_ready` ∧ `friends_search_preferences.setup_started` ∧ `search_area_ready`.
- **`friends_private.pair_allowed(a,b)`** (FD:35):
  - `a<>b`, both pass `eligible`, and `safety_pair_allowed` holds (no block in either direction, PP:493).
  - Ages are reciprocal, using integer age in NY time against each other's ageMin/ageMax.
  - `ST_DWithin(geography ref_a, ref_b, least(radiusA, radiusB)*1609.344)` holds. PostGIS geography uses the spheroid.
  - It does **not** look at `connections`.
- **`friends_private.lock_pair(a,b)`** (FD:55), in this order:
  1. `auth.users` FOR SHARE.
  2. `social_private.lock_pair`: profiles FOR SHARE, then `safety_private.lock_pair` (profiles FOR KEY SHARE plus a transaction advisory lock `hashtextextended('pebble.safety.pair.v1:'||least||':'||greatest,0)`; raises 25001 if not READ COMMITTED and 22023 if a=b) (PP:500, PP:751).
  3. `account_settings`, `detailed_settings`, the current location refs, assertions, places and `friends_search_preferences`, all FOR SHARE in id order.
- **`social_private.discoverable(p)`** (PO:178) = `legacy_discoverable` (old full-profile rules, PO:158) ∨ (`discovery_allowed` ∧ `matching_profile_ready` ∧ ((friends enabled ∧ `setup_started`) ∨ (dating enabled ∧ dating profile enabled))).
- **`friends_discoverable(p)`** (PO:190) = `friends_discovery_enabled` ∧ (`legacy_discoverable` ∨ (`matching_profile_ready` ∧ `setup_started`)).

### 2.2 Friends discovery RPCs [Friends/Active §2]

**`get_friends_scoring_pool(actor_in uuid, excluded_in jsonb) → jsonb`** (FD:80; service_role only, FD:183)
- Not called with `service_role` → `42501` "Server scoring only".
- `excluded_in` must be an array of at most 200 UUID strings (`location_private.valid_uuid`) with no duplicates; otherwise `22023`.
- `!friends_private.eligible(actor_in)` → **`FR409`**.
- Candidate selection:
  - Prefilter: any `friends_search_location_refs` row within the **viewer's** radius of the viewer's ref (one direction, uses the gist index from FD:76), joined to that user's prefs where the ref is their current resolved ref.
  - Exclude: self, anyone in `excluded_in`, anyone failing `pair_allowed`, and **any** `connections` row for the pair (pending in either direction or accepted).
  - Order by `distance` then `user_id`, LIMIT **100**. Distance is `ST_Distance(geography)/1609.344` from viewer to candidate.
- Returns `{viewer: signals(actor), candidates:[signals ∪ {id, distanceMiles (unrounded float), viewerRadiusMiles, candidateRadiusMiles}]}`, ordered by distance and id.
- `signals` = `scoring_signals(p)` ∪ `{goals: friends prefs.goals}` (FD:71).
- `scoring_signals(p)` (SIG:56, never redefined) = `{interests: all user_interests.text sorted COLLATE "C", intervals}`:
  - `intervals` is `null` when `scoring_settings.time_zone` is null.
  - Otherwise, for each local day offset 0–14 from today in the user's zone, take each `availability` row whose `dow` matches. Build the local wall-clock start/end (`end_time` 24:00 rolls to the next midnight) and convert to timestamptz in that zone.
  - Clip to `[statement_timestamp(), +14 days]` and drop empty intervals.
  - Drop rows whose start or end does not survive a zone round-trip (spring-forward gap).
  - Output `[{start,end}]` sorted by start, **not merged**.

**`project_friends_candidates(targets_in jsonb) → jsonb`** (final text: DPD:77, then rewritten by PC:154 to call `discovery_details(actor,target,'friends')`; granted to authenticated)
- Validation: READ COMMITTED; array of at most **30** UUID strings, distinct, not containing self; otherwise `22023`.
- Locks `auth.users` and profiles for actor plus all targets FOR SHARE in id order. Then for each target **in UUID order** (not input order) it takes `friends_private.lock_pair`.
- A target is **silently skipped** if `!pair_allowed` or any `connections` row exists. It does not check `excluded` lists or eligibility drift beyond `pair_allowed`.
- Returns `{candidates:[...]}`. Each entry has:
  - `id`, `name` (display_name), `age` (NY time, integer), `city` (location_city), `bio`.
  - `avatar` = `profiles.avatar_url` only when there is **no** photos row, else null.
  - `photoRevision` = 0 if `jpeg` is null, else `photos.revision`.
  - `interests`, sorted "C".
  - `areaDistanceMiles` = `ceil(ST_Distance/1609.344)::int`, computed ref to ref.
  - Merged from `discovery_details`: `details` and `sharedAvailability`.
- **`matching_private.discovery_details(viewer, target, mode)`** (generated in PC:126–157 from DPD:6):
  - Reads `profile_details.facts` FOR SHARE.
  - `details` includes `education` / `occupation` / `languages` only when `facts.visibility.X='true'`, the value is non-empty (languages: array length > 0), and `coalesce(profile_customization.audiences.X, 'both') ∈ ('both', mode)`.
  - `sharedAvailability` is null unless both users have `show_availability` and a non-null `time_zone`. When both do, it uses the **viewer's** zone and builds 15 local days × periods (late night 0–6, morning 6–12, afternoon 12–18, evening 18–24).
  - It returns the earliest slot where viewer interval ∩ target interval ∩ period lasts at least **30 min**, as `{dayOfWeek: 0=Sun, period, timeZone}`.
  - A 2-arg wrapper calls it with mode `'both'` (PC:161).

**`friends_discovery_connection(target_in uuid, action_in text) → jsonb`** (final: RM:139; authenticated)
- READ COMMITTED required. A null target, a target equal to self, or an action outside `request`/`accept` → `22023`.
- Takes `friends_private.lock_pair`. `!pair_allowed` → `42501`.
- Existing connection whose `social_private.relationship_modes.mode='dating'` → **`FR409`** ("Respond through Dating").
- `request` while a pending request from the **other** person exists → **`FR409`**. A mutual request does **not** auto-accept; the user must accept explicitly.
- `accept` with no connection, or with a pending connection the actor started → **`FR409`**.
- Otherwise it calls `public.social_connection(target, action)` (PP:783):
  - Takes `social_private.lock_pair` and locks `account_settings`.
  - Requires `safety_pair_allowed` ∧ both `social_private.discoverable` ∧ the connection is not in `safety_private.revoked_connections`; otherwise `42501`.
  - No row: `request` inserts pending `(least, greatest, initiated_by=actor)`; `accept` raises `42501`.
  - Pending from the other person: set `accepted`.
  - Already sent or accepted: no-op.
  - Returns `connection_state` = `{status: none|sent|incoming|connected, conversationId}`. `conversationId` is `public.conversations.id` where `source_key='direct:<a>:<b>'`, only once accepted.
- After that, if no connection existed before **or** the recorded origin is 'friends', it runs `record_relationship_mode(...,'friends')`, which upserts into `social_private.relationship_modes` (RM:124). A mode change is refused with `42501`.
- Triggers on `connections`:
  - INSERT: `trg_connections_before_insert` (20261013130000_connection_requests.sql:24) normalizes a<b, raises `CON02` if blocked, and raises **`CON04`** when `connection_request_log` has ≥10 rows for this initiator in the last 24 h. Otherwise it appends a log row. The log is never refunded, including for cancelled requests.
  - `zz_safety_connections_guard` (PP:567–586): INSERT must be pending and initiated by the actor; UPDATE may only go pending→accepted by the non-initiator.
  - `social_discovery_admission` (PP:965) re-checks `discoverable` for both people.
  - `messaging_sync_connection` (20261013125000:329–386): on becoming accepted it runs `messaging_open_direct`, which creates or reopens the direct conversation.
  - Push triggers: `push_on_connection_request` and `push_on_connection_accepted`.
  - The `canonical_connection_allowance_guard` in 20261031000100 is a no-op in the full chain because the log table already exists (line 10).
  - `get_connection_request_allowance()` returns `{limit:10, used, remaining, availableAt}`.

### 2.3 Friends status / setup [Friends/Active §3]

- **`get_friends_discovery_status()`** (final PO:225) returns `{available:true, eligible: reason is null, reason}`. `reason` is the first match in this order:
  1. No profile row or null birthdate → `profile`.
  2. Age not 18–99 → `age`.
  3. `!friends_discovery_enabled` → `discovery_off`. This also fires when there is no `account_settings` row or the discoverable master is off.
  4. `!matching_profile_ready` → `profile`.
  5. No prefs row that is valid and has a non-null `resolvedLocationRef` → `preferences`.
  6. `!search_area_ready` → `location`.
  7. `!setup_started` → `preferences`.
- **`get_progressive_matching_setup()`** (PO:265) returns `{profileReady: matching_profile_ready, friendsAreaReady: search_area_ready, groupScheduleReady: active_friends_private.schedule_ready}`.
  - `schedule_ready` (PO:246) requires `scoring_settings.time_zone` to be non-null and a continuous weekly availability run of **at least 3600 s**.
  - Weekly slots are mapped to `dow*86400 + seconds`, duplicated with a +604800 shift so runs can wrap across the week. Adjacent slots join only when `start == previous end` exactly.
- **`start_friends_discovery()`** (PO:274) raises **`FR409`** unless `friends_discovery_enabled` ∧ `matching_profile_ready` ∧ `search_area_ready`. It sets `friends_search_preferences.setup_started=true` and returns `get_friends_discovery_status()`. It is naturally idempotent.
- Related writer: `save_friends_search_preferences` (PO:77) sets `setup_started=true` only when a ref is present **and** `deferDiscovery` is absent. Column default: existing rows were backfilled to true, and the default is false from then on (PO:74–75).

### 2.4 Active Friends state machine and SQL [Friends/Active §4]

**Policy singleton** (AF:10). Defaults:

| Field | Default | Allowed range |
|---|---|---|
| `enabled` | **false** | — |
| `algorithm_version` | `'active-friends-fifo-v1'` | — |
| `review_seconds` | 300 | 30–900 |
| `preferred_grace_seconds` | 30 | 0–300 |
| `minimum_minutes` | 60 | 1–240 |

No migration ever sets `enabled=true`. Only demos and tests do (`scripts/demo-seed/active.ts:15`).

**Eligibility.** `active_friends_private.eligible(p)` (final PO:286) requires:
- Active, non-anonymous, non-deleted, non-banned account (compared to `clock_timestamp`).
- Finite birthdate; age 18–99 (NY).
- Valid username and display name; bio ≤ 1000.
- `matching_profile_ready` and `schedule_ready`.
- 1–56 availability rows with valid formats and no same-day overlaps.
- `search_area_ready`.

It does **not** require the friendsDiscovery or discoverable flags, `setup_started`, or `account_settings` intents.

**`pair_allowed(a,b)`** (AF:118): both eligible ∧ `safety_pair_allowed` ∧ reciprocal age ∧ `ST_DWithin(least radius)`. It has **no** connection exclusion, so existing friends may group together.

**`valid_roster(people[], starts, ends, area)`** (AF:131) requires:
- 2–9 distinct people.
- Finite bounds; `ends ≤ now+14d`; `ends − greatest(starts, now) ≥ minimum_minutes`.
- Every person eligible and every pair allowed.
- Each person's `range_agg(scoring_signals.intervals)` contains `[effective_start, ends)`.
- The place is enabled, `verified_until > now`, and within each person's own radius of their ref.

**Unit states:** `queued`, `reserved`, `formed`, `cancelled`, `declined`, `expired`. **Displayed states:** `idle`, plus `accepted`, which is derived as reserved ∧ the actor's response is accepted. Proposal states: `reserved`, `formed`, `cancelled`, `expired`. Member response: `pending` → `accepted`.

**`public_status(actor)` / `get_active_friends_status()`** (AF:178, AF:207)
- Picks the actor's units with live ones (queued/reserved) first, then `created_at desc`.
- Returns idle as `{"state":"idle","entryId":null,"queuedAt":null,"proposal":null,"groupId":null,"lastOutcome":null,"choices":null,"enabled":<policy>}` when there is no unit, or when the unit is `formed` but the actor has since left the group.
- For a `reserved` unit it locks the proposal FOR UPDATE, plus users, profiles, pair locks and the place. **This read has side effects:**
  - If the proposal has expired → `release_proposal('expired')`, then recurse.
  - If `!valid_roster` → `release_proposal('cancelled')`, then recurse.
- Otherwise it returns `{enabled, state, entryId, queuedAt, lastOutcome, proposal, choices:{preferredGroupSize, minimumGroupSize, maximumGroupSize, allowExistingGroups}, groupId (only when formed)}`.
- `proposal` = `{id, expiresAt, groupId, meetingArea: places.label, commonWindow: {start,end} only if every member has show_availability else null, members: [{id, name, age, response, avatar:null}] sorted by id}`.

**`active_friends_command(command_in jsonb)`** (AF:399; authenticated). Order of checks:
1. READ COMMITTED, else `25001`.
2. Exactly the keys `{action, requestId, data}`; `data` is an object; `action` is one of `join|cancel|accept|decline|smaller|ready|cancel-growth|leave|rename`; `requestId` is a valid UUID. Otherwise `22023`.
3. Policy FOR SHARE. If disabled, `join`, `accept`, `smaller` and `ready:true` raise **`AF503`**. This happens before the idempotency lookup, so a replay is also rejected while paused.
4. `pg_advisory_xact_lock(hashtextextended('active-friends-command:'||actor,0))`.
5. Idempotency: if `commands(actor, requestId)` exists, a different payload raises **`AF409`**; otherwise it returns a **fresh** `public_status` (not a cached result). On success it inserts `commands(payload, result={state})`. Commands are retained 30 days.

Actions:
- **join**
  - `data` must be exactly `{preferredNewFriends, minimumGroupSize, maximumGroupSize, allowExistingGroups}` with numbers and a boolean; otherwise `22023`.
  - `preferred = newFriends+1` must be 2–9; `minimum` 2–preferred; `maximum` preferred–9; values must be integers. Otherwise `22023`. A non-integer string cast may surface `22P02`.
  - Profile FOR SHARE. `!eligible` → `AF409`; already has an occupancy row → `AF409`.
  - Inserts the unit (queued), its unit_member and occupancy.
- **cancel** (`data` must be `{}`): if the actor has an occupancy row → `cancel_unit`; otherwise a no-op. Cancelling a group-growth unit cancels it for every group member.
- **accept / decline / smaller**
  - `data` is `{proposalId}`, or `{proposalId, memberIds[]}` for smaller; otherwise `22023`.
  - Locks the proposal with the actor as a member; not a member → `42501`.
  - `formed` + accept → return status. Any other non-reserved state → `AF409`.
  - Expired → `release_proposal('expired')` and return status **without error**.
  - **decline** → `release_proposal(p, 'declined', actor's unit)`.
  - **accept** → set `response='accepted'` (keeps the first `responded_at`) → `confirm_proposal`.
  - **smaller**:
    - The actor must already have accepted, else `AF409`.
    - `memberIds` must be 2–9 UUID strings, else `22023`; a strict subset that includes the actor, distinct, all proposal members, else `22023`.
    - It may not drop current group members, else `AF409`.
    - Every selected unit must be whole (no partial units) and within its own size bounds, and `valid_roster` must pass; else `AF409`.
    - Then: release the original as `cancelled` (requeues everyone), insert a new proposal with the same window, place and group and a new expiry, add **all** pending members, and set the selected units to `reserved`.
    - The lease is not cleared here. Units outside the subset stay requeued with `last_outcome='cancelled'`.
- **ready / cancel-growth / leave / rename**
  - `data` must be `{groupId, ready:boolean}` / `{groupId}` / `{groupId}` / `{groupId, name}` with name 1–80 chars and a non-empty language key; otherwise `22023`.
  - Locks the group FOR UPDATE; not a current member → `42501`.
  - **rename** updates the name. The revision does not change; a realtime trigger fires.
  - **leave** sets `left_at`. Trigger `roster_changed` (AF:333): revision+1, delete ready rows, `cancel_unit` every live group unit.
  - **cancel-growth** or **ready:false**: `cancel_unit` all live group units, then delete the ready rows.
  - **ready:true**:
    - Actor ineligible or already has an occupancy row → `AF409`; current member count ≥ `target_size` → `AF409` "Group is full".
    - Upsert `ready(group, actor, revision)`.
    - If every current member is ready at the current revision: any member ineligible or occupied → `AF409` (the actor's ready row rolls back too). Otherwise insert a group unit `{group_id, group_revision, member_count=n, preferred=target_size, minimum=n+1, maximum=target_size, allow_existing=true}` plus unit_members and occupancy for everyone.
- Every action returns `public_status(actor)`.

**`release_proposal(p, outcome, drop_unit)`** (AF:155)
- No-op unless the proposal is `reserved`. Sets it to `expired` if outcome='expired', otherwise `cancelled`.
- For each reserved unit, locked in id order:
  - **Terminal** — when it is `drop_unit`, or the outcome is expired and the unit has any pending member, or `member_count` ≠ actual, or any member is ineligible. The state becomes expired/declined/cancelled per outcome; `last_outcome=outcome`; lease cleared; occupancy deleted; group ready rows deleted.
  - **Requeue** otherwise — `state=queued`, `last_outcome=outcome`, `proposal_id=null`, lease cleared, `not_before=now`, `queued_at` **preserved** (keeps FIFO priority).
- `cancel_unit(unit, outcome='cancelled')` (AF:322): a reserved unit goes through `release_proposal` with that unit dropped; a queued unit becomes `outcome`, occupancy is deleted, and group ready rows are cleared.

**`confirm_proposal(p)`** (AF:347)
- Returns early in these cases:
  - Already `formed` → return the group id.
  - Not reserved, or expired → `release('expired')` and return null.
  - Any unit state or `proposal_id` mismatch, a size outside a unit's bounds, a `member_count` mismatch, occupancy count ≠ people, or `!valid_roster` → `release('cancelled')`.
  - For growth: revision changed, people > `target_size`, any current member's `maximum_size` < people, or a current member is missing from the roster → `release('cancelled')`.
  - Any member still pending → return null and wait.
- Formation:
  - **New group** gets `target_size = greatest(n, least(min(units.maximum_size), max(units.preferred_size)))` and **name is null**.
  - The proposal becomes `formed` with `formed_group`; units become `formed` with `group_id` and `finished_at`; occupancy is deleted.
  - Group members are upserted with `join_seq = groups.next_seq`. On conflict (a rejoin) it sets `left_at=null`, `read_seq = join_seq−1` and the new `maximum_size`.
  - Group revision+1; `target_size = least(target_size, min(current members' maximum_size))`; ready rows cleared.
- **No `public.conversations` row and no connections are created.** The group is its own chat.

**`claim_active_friends_job() → jsonb | null`** (AF:220; service_role)
- Policy FOR SHARE; returns null if disabled. Runs `expire_due()`, which takes up to 100 due proposals `FOR UPDATE SKIP LOCKED`.
- **Anchor**: the oldest queued unit (`queued_at`, `id`) with `not_before ≤ now`, no live lease, `member_count` matching, and all members eligible, taken `FOR UPDATE SKIP LOCKED`. None → null.
- Sets `lease_token = new uuid` and `lease_until = now + 30 s`. Only the anchor is leased.
- **Pool**:
  - `geographic`: units occupied by users having **any** location-ref row within an anchor member's own radius.
  - `nearby`: queued units with no live lease (the anchor is exempt), where at least one (anchor member, unit member) pair passes `pair_allowed` and all members are eligible. Ordered anchor first, then `queued_at`, `id`; LIMIT **50**.
  - Then a cumulative member count ≤ **100**, in the same order.
- Returns:
  - Top level: `{algorithmVersion, unitId, leaseToken, now, preferredSizeGraceSeconds, minimumOverlapMinutes, units, areas}`.
  - `units`: `[{id, groupId, queuedAt, preferredSize, minimumSize, maximumSize, allowExistingGroups, members}]`, ordered by `queued_at`, `id`.
  - `members`: `[snapshot]` sorted by id. `snapshot` = `scoring_signals` ∪ `{id, age, ageMin, ageMax, radiusMiles, latitude, longitude, goals, blockedIds}`, where `blockedIds` covers blocks in either direction among all pool people (AF:210).
  - `areas`: up to 50 enabled, verified places within **every anchor member's** radius, ordered by maximum distance to anchor members, then id: `[{id, latitude, longitude}]`.

**`finish_active_friends_job(unit_in, token_in, selection_in)`** (AF:278; service_role)
- Disabled → `{"state":"paused","processed":0}`.
- `selection_in = JSON null` → clear the lease and set `not_before = now + 5 s` where the unit is queued, the token matches and the lease is live. Returns `{state: found ? 'waiting' : 'uncertain', processed: 0}`.
- Shape check: exactly 4 keys `{unitIds, window, areaId, algorithmVersion}`; `unitIds` is an array of **2–9 units**; `algorithmVersion` equals the policy value. Otherwise `22023`. Units must be distinct and include the anchor, else `22023`. The window's extra keys are not checked; bad timestamps or UUIDs surface as raw cast errors.
- Locks the selected units in id order.
- Raises **`AF409`** in any of these cases:
  - The anchor is not queued, the token is wrong or the lease has expired, or any selected unit is not queued.
  - After locking users, profiles and all pair locks: occupancy count ≠ people, a size is outside some unit's min–max, a `member_count` mismatch, or more than one group unit.
  - A group unit is included and some non-group unit has `allow_existing=false`.
  - Group revision mismatch.
  - Still inside the anchor's preferred-size grace (`now − queued_at < grace`) and people ≠ the anchor's `preferred_size`.
  - `!valid_roster` (PostGIS and interval recheck).
- Success: insert a proposal with `expires_at = now + review_seconds`, add all members as pending, and set the units to reserved (lease cleared, `last_outcome` null). Returns `{"state":"reserved","processed":1}`.

**`reconcile_active_friends_job(unit_in)`** (AF:614; service_role)
- Returns `{state:'reserved', processed:1}` if the unit is reserved or formed; `waiting` if it is queued with a null lease token; otherwise `uncertain` with `processed:0`. A missing unit gives `uncertain`.

**`sweep_active_friends()`** (AF:590; service_role)
- Runs `expire_due`.
- Then, `FOR UPDATE SKIP LOCKED` with LIMIT 100, it runs `cancel_unit` on queued units that have a member-count mismatch, an ineligible member, or an intra-unit pair that is no longer allowed (e.g. a block inside the group).
- Deletes commands older than 30 days. Returns `{"ok":true}`.

**`maintenance()`** (AF:604; pg_cron)
- Runs `expire_due`.
- Deletes commands older than 30 days and non-reserved proposals with `closed_at` older than 30 days (`proposal_members` cascade).
- Deletes finished units older than 30 days that have no occupancy and no `proposal_members` reference.

**Group reads and messaging**
- `adult_account` (AF:503) = active, non-anonymous, non-deleted, non-banned, and 18 or older.
- **`get_active_friends_groups()`**: a non-adult gets `{"groups":[]}`. Otherwise up to 100 current memberships, ordered by `created_at desc`.
- **`get_active_friends_group(id)`** returns `group_json`, or `42501` if the caller is not an adult or not a current member. `group_json` fields:
  - `{id, name, targetSize, kind:'friends_group', createdAt}`.
  - `latestMessage`: newest message with `seq ≥ own join_seq` whose sender is null, self, or not blocked.
  - `unreadCount`: visible messages with `seq > read_seq` from others.
  - `members`: current members only, as `{id, display_name, avatar_url:null, last_read_seq}`. `display_name` is `'Member'` and `last_read_seq` is 0 when the pair is blocked; `display_name` is `'Former member'` when the profile is missing.
  - `searchState`: the live unit's state if any, else `'readying'` if any ready row exists at the current revision, else `'idle'`.
  - `readyMemberIds`.
- **`active_friends_history(group, before)`**: `42501` if not an adult or not a member; `22023` if the cursor is outside 1..2^53−1.
  - Returns the newest **100** visible messages with `seq ≥ join_seq` and `seq < before`, in ascending seq order.
  - `nextCursor` = minimum seq when exactly 100 rows came back, else null.
  - Message JSON: `{id, conversation_id: group_id, seq, sender_id, body, created_at}`.
- **`active_friends_send(group, body, request)`**
  - Body is 1–2000 chars with a non-empty language key and a non-null request; otherwise `22023`.
  - Takes advisory lock `'active-friends-message:'||actor`, then the group FOR UPDATE. Not a member or not an adult → `42501`.
  - Takes `social_private.lock_pair` with every other member (25001 if not READ COMMITTED).
  - Idempotent on `(sender_id, request_id)`: a retry with a different group or body, or one that predates the current join, → `AF409`; otherwise return the existing message.
  - Seq comes from `groups.next_seq++`; exhaustion → `AF409`. Blocks do not stop sending; blocked peers just can't see the message.
- **`active_friends_read(group, seq)`**
  - Member row FOR UPDATE.
  - `seq` must be 0, or an existing visible message with seq ≥ join_seq; otherwise `22023`.
  - `read_seq = greatest(read_seq, seq)`. Returns `{lastReadSeq}`.
- Realtime (RT:120–141): triggers on messages, group_members and group renames call `realtime.send('changed', 'messaging:<uid>')` for visible members. `messaging_typing` uses `get_active_friends_group` for authorization (20261115040000:13).

### 2.5 TypeScript scoring and selection (API layer — must be ported exactly)

All of these run in the API process. Their input is the private pool JSON from the service-role RPCs; their output is only ids.

#### 2.5.1 Common signal functions

- **`normalizedInterest(s)`** = NFC → trim → collapse whitespace runs to one space → lower-case. **`canonicalInterest`** then applies the alias map `{boardgames, board-games → 'board games'; sci-fi, 'sci fi' → 'science fiction'}` (`shared/interests.ts:4-18`).
- **`interestSimilarity(a,b)`** is Jaccard over the canonical sets: `|A∩B| / |A∪B|`. It is `null` when the union is empty (`shared/interests.ts:20-26`).
- **`friendshipGoalScore(a,b)`** works on `normalizedInterest` sets. It is `null` if either set is empty, otherwise `sqrt(c/|A| · c/|B|)` with `c = |A∩B|` (`api/matching/friends-scoring.ts:20-25`).
- **`intentionScore(a,b)`** (`api/matching/dating-scoring.ts:23-35`).
  - Willingness map:
    - 'Long-term relationship' → {long};
    - 'Long-term, open to short' → {long, short};
    - 'Short-term, open to long' → {long, short};
    - 'Something casual' → {short}.
  - '' and 'Still figuring it out' → `null`.
  - Score = `sqrt(c/|L| · c/|R|)`.
- **`continuousAvailabilityScore(a, b, min, cap)`** (`api/matching/signals.ts:20-30`).
  - `null` if either side is `null`.
  - Otherwise merge each side's intervals, sorted by start, where an interval that starts at or before the previous end is merged into it.
  - Walk both lists with two pointers. Each pairwise overlap of **≥ min minutes** adds its duration. Advance whichever interval ends first; on a tie, advance the left.
  - Score = `min(1, usable/cap)`.
- **`reciprocalDistanceScore(d, rA, rB)`** = `sqrt(max(0, 1−d/rA) · max(0, 1−d/rB))` (`signals.ts:32-34`).
- **Intervals schema:** at most 168 `{start, end}` ISO datetimes with offset, `start < end`, or `null` (`signals.ts:3-5`). The SQL source is described in §2.14 (`matching_private.scoring_signals`).

#### 2.5.2 Friends ranking: `friends-rules-v1` (`api/matching/friends-config.ts`, `friends-scoring.ts`, `friends-recommendations.ts`)

- **Weights:** interests 0.40, availability 0.35 (min 60 min, cap 240 min), goals 0.15, distance 0.10. A `null` component counts as **0.5**.
- `score = Σ wᵢ·cᵢ`. Sort by score desc, then id asc by plain code-unit compare.
- **Pool validation** (`friends-scoring.ts:11-17`), any failure → 503:
  - at most 100 candidates;
  - unique ids;
  - `distanceMiles ≤ min(viewerRadius, candidateRadius)`;
  - radii in (0, 100].
- **Batch flow** (`friends-recommendations.ts:27-46`):
  1. `pool = get_friends_scoring_pool(actor, excludedIds)` via the service role, with a 5 s timeout and no retry. FR409 → `FriendsEligibilityError` (409); any other error → 503.
  2. Rank. If the actor or an excluded id appears in the ranking → throw (503).
  3. Take the top **30** ids and call `project_friends_candidates(top30)` with the **actor** JWT. FR409 → 409.
  4. Any projected id not in the top 30 → 503.
  5. Output the projected candidates in **ranking order** (not projection order), sliced to `limit`. Candidates the projection drops are skipped; there is no backfill beyond 30.

#### 2.5.3 Dating ranking: `dating-rules-v1` (`api/matching/dating-config.ts`, `dating-scoring.ts`, `dating-recommendations.ts`)

- **Weights:** intention 0.35, interests 0.30, availability 0.20 (60/240), distance 0.15. Neutral value 0.5.
- Sort by score desc, then `id.localeCompare(other, 'en')`. This tiebreak differs from Friends (locale vs code unit). For lower-case uuids the two orders coincide.
- **Pool validation:** at most 100 candidates; `intention` must be one of the six enum strings; the same distance refinement as Friends.
- **`rankedDatingCandidate`** (D5): project the top **3** one at a time, sequentially, and return the first non-null; otherwise `{candidate:null}`. A projected id mismatch → error (503).
- **`rankedDatingBatch`** (D6): over ranked positions `offset = 0, 3, 6, …` while `offset < min(20, n)` and fewer than `limit` collected:
  - project 3 at a time **in parallel**;
  - keep the non-null results in rank order;
  - finally slice to `limit`.
  - So at most 21 projections are attempted (positions 0–20).
  - DL409 from the pool → 409 `dating_setup_required`. Projection never raises DL409 ([Dating §1]).

#### 2.5.4 Active Friends group search: `active-friends-fifo-v1` (`api/matching/active-config.ts`, `active-search.ts`)

**Constants:** maxPeople 100, maxUnits 50, maxGroupSize 9, beamWidth 8, maxExpansions 512, waitBandSeconds 30. Defaults: grace 30 s, minimum overlap 60 min, review 300 s. The grace and minimum come from the leased job.

**`ActivePoolSchema`** (`active-search.ts:7-28`): the anchor `unitId` must be present; people unique and ≤100; units unique and ≤50; person ages 18–99; `intervals` non-null.

**Distance** `miles(a,b)`: haversine with R = 3958.7613 mi, **× 1.006** (a conservative margin; PostGIS re-checks at `finish`).

**`pairAllowed`:**
- no block in either direction (`blockedIds`);
- each person's age is within the other's `[ageMin, ageMax]`;
- `miles ≤ min(radiusA, radiusB)`.

**`commonActiveWindow(members, minMinutes)`:** start from (−∞, ∞). For each member, merge their intervals and intersect with the running set, keeping only pieces **≥ minMinutes**. An empty result → `null`. Otherwise return the earliest piece by start.

**`evaluate(units)`** returns `null` (reject) if any of these hold:
- total size > 9;
- size > any unit's `maximumSize`;
- more than one existing-group unit;
- an existing-group unit combined with a new unit that has `allowExistingGroups=false`;
- any pair is not allowed;
- there is no common window;
- there is no area within **every** member's radius (first match in `areas` order).

Otherwise `compatibility` = the mean over all pairs of `0.4·interest + 0.15·goal + 0.35·availability(min, cap 240) + 0.1·max(0, 1 − miles/min(radii))`, with null components counted as 0.5. A group with no pairs scores 0.5.

**`chooseActiveGroup`:**
1. `gracePassed` = now − anchor.queuedAt ≥ grace.
2. **Peers** = the other units. Before the grace ends, a peer qualifies only if `minimumSize ≤ anchor.preferredSize ≤ maximumSize`. Sort peers by `queuedAt`, then id.
3. `waitBand(units)` = the maximum, over the non-anchor units, of `floor(max(0, now − queuedAt) / 30 s)`.
4. `fit = 0.6·(1 − |anchor.preferredSize − size|/8) + 0.4·compatibility`.
5. **Ranking** of candidate sets: `waitBand` desc, then `fit` desc, then the joined unit-id string asc.
6. A set is **acceptable** when every unit's `size ≥ minimumSize` and (`gracePassed` or `size === anchor.preferredSize`).
7. **Greedy FIFO pass:** add peers in order, keeping each valid addition. Track the best acceptable set. Stop once `size ≥ anchor.preferredSize`.
8. **Beam search:** depth < 8. Each depth expands every beam entry by every unused peer, de-duplicated by the sorted id set, and keeps the top 8 by rank. Track the best acceptable set.
9. The total number of `evaluate` calls is capped at 512, shared by both passes.
10. **Return** `{algorithmVersion, unitIds: sorted, window, areaId}` or `null`.

### 2.6 Connection, block and report RPCs [Safety §1]

**Common building blocks**
- **`safety_private.actor()`**, final at P:2112-2115. It raises 28000 'Verified signed-in account required' when `auth.uid()` is null or there is no `auth.users` row with `is_anonymous=false`. Every RPC below starts with it.
- **`safety_private.lock_pair(a,b)`** (P:500-510):
  - Raises 25001 if the transaction is not READ COMMITTED.
  - Raises 22023 'Invalid pair' if a or b is null or a=b.
  - Takes `profiles` rows for a and b `FOR KEY SHARE`, ordered by id.
  - Takes `pg_advisory_xact_lock(hashtextextended('pebble.safety.pair.v1:'||least||':'||greatest, 0))`.
- **`social_private.lock_pair`** (P:751-757) first takes `profiles FOR SHARE` (ordered), then calls the above.
- **`public.safety_pair_allowed(a,b)`** (P:493-495) is true when a and b are non-null, distinct, and there is no `blocks` row in **either direction**. Not executable by browsers.

**`get_owner_block_state(target_in uuid) → jsonb`** (P:600-604)
- Raises 22023 'Invalid target' if target is null or equals the actor. It does not check that the target exists.
- Returns `{targetId: uuid, outgoingBlocked: bool, enforcement: "contact-mutations-only"}`.
- Only the outgoing direction is ever reported.

**`get_owner_blocklist() → jsonb`** (P:605-610)
- Returns `{enforcement: "contact-mutations-only", blocks: [{targetId, displayName: null, blockedAt}]}`, ordered by `blocked_id`.
- `displayName` is always null.
- `blockedAt` is null when `created_at` is null or infinite. Otherwise it is the `jsonb` default timestamptz rendering, which carries an offset (e.g. `+00:00`) and depends on the session TimeZone. This is a different format from the report `receivedAt`.

**`block_owner_target(target_in uuid) → jsonb`** (P:611-616)
- Calls `lock_pair(actor,target)`, which can raise 25001 or 22023 (null or self target).
- Runs `INSERT blocks … ON CONFLICT DO NOTHING`, so it is idempotent.
- A target with no profile, or an actor with no profile, gives FK error 23503.
- Returns `get_owner_block_state`.
- The trigger `safety_blocks_guard` (P:544-560) then:
  - Rejects any UPDATE with 42501.
  - Rejects INSERT/DELETE unless the actor is the blocker, or `maintenance()` is true, or it is a profile-cascade cleanup; otherwise 42501 'Owner block mutation required'.
  - Takes `lock_pair` again.
  - On INSERT, sets `created_at := statement_timestamp()`.
  - On INSERT, adds **every** `connections.id` for the pair (pending or accepted) to `safety_private.revoked_connections` (`ON CONFLICT DO NOTHING`). This quarantines the relationship.
- After INSERT/DELETE, `messaging_realtime_block` emits realtime notices to both users (`20261115030000:108-111,145`).
- Nothing is deleted: connection rows, conversations, participants, messages and relationship modes all stay. The migration also back-filled quarantine for pairs that were already blocked (P:562-563).

**`unblock_owner_target(target_in uuid) → jsonb`** (P:617-623)
- Same lock and the same errors as block.
- Deletes only the actor's outgoing row; it is idempotent.
- Does **not** remove quarantine markers, remove the reverse block, or recreate any connection.
- Returns the state object.

**`submit_safety_report(report_in jsonb) → jsonb`** (P:634-658)
- Raises 25001 if not READ COMMITTED.
- Input checks, all raising 22023 (P:638-645):
  - `report_in` must be an object with **exactly 4 keys**: `requestId`, `targetId`, `reason`, `context`.
  - `requestId` and `targetId` must be 36-character strings matching `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`, or the nil UUID, or the all-`f` UUID.
  - `reason` must be a string exactly equal (collation "C", so case-sensitive) to one of: `Harassment`, `Inappropriate content`, `Impersonation`, `Safety concern`, `Other`.
  - `context` must be a string of at most 1000 characters. An empty string is allowed and nothing is trimmed.
  - A target equal to the actor raises 22023 'Invalid report target' (P:647).
  - The target is not checked against profiles, by design.
- Locks `pg_advisory_xact_lock(hashtextextended('pebble.safety.report.v1:'||actor, 0))`, so all of one actor's reports are serialised (P:648).
- **Replay comes before the rate check** (P:649-653). If `(actor, requestId)` already exists:
  - Same target, reason and context (exact C-collation compare) returns the original receipt.
  - Anything different raises **SR409** 'Report request conflict'.
- **Rate limit** (P:654-655): **SR429** when the actor already has ≥5 reports with `received_at > statement_timestamp()-1 hour`, or ≥20 in the last 24 hours. The windows roll and count across all targets.
- Inserts the report and returns the receipt (P:625-627): `{id: uuid, requestId, targetId, receivedAt: "YYYY-MM-DDTHH24:MI:SS.US" + "Z" in UTC with 6 fractional digits, status: "received"}`.
- The receipt never includes reason or context.

**`get_owner_safety_report(request_id_in uuid) → jsonb`** (P:628-633)
- Returns the receipt for `(actor, request_id)`.
- Raises **PT404** 'Owner receipt unavailable' when there is no row, including another owner's request.

API mapping (`api/safety.ts:12-17`): 28000→401; 22023/23514/23503→400; SR409→409; SR429→429; PT404→404; PT503/42501/25001→503. PT503 only exists in the superseded `SS/safety-contact-guards-migration.sql:96`.

**`social_connection(target_in uuid, action_in text) → jsonb`** (P:783-805; not redefined later)
- Raises 22023 when target is null or self, or the action is not one of `get|request|accept|remove`.
- **`get`**: returns `connection_state` without taking locks.
- Otherwise it takes `social_private.lock_pair`, selects the connection, and takes `account_settings` rows for both users `FOR SHARE` (ordered).
- **`remove`**: `DELETE` by `c.id` with **no** block or discovery check. It works on quarantined rows too.
- For `request` and `accept`:
  - Raises 42501 'Connection unavailable' if `!safety_pair_allowed`, either user is not `social_private.discoverable`, or the existing connection is in `revoked_connections`.
  - No row + `accept` → 42501 'No incoming request'.
  - No row + `request` → INSERT a pending row.
  - Pending row initiated by the other user → UPDATE to `accepted`. This applies to **both** `request` and `accept`, so a request auto-accepts an incoming one.
  - `accept` on the actor's own pending row → 42501.
  - `request` on the actor's own pending row, or on an accepted row → no-op.
- Returns `connection_state` (P:776-782): `{status: none|sent|incoming|connected, conversationId: uuid|null}`.
  - `conversationId` is set only when connected (chat looked up by `source_key='direct:a:b'`).
  - Status is `none` when the pair is blocked or the connection is revoked.
- **INSERT trigger chain on `connections`.** BEFORE triggers fire in name order:
  1. `social_discovery_admission` (P:965-975): unless `maintenance()`, both users must be `discoverable` → 42501.
  2. `trg_connections_before_insert` (`20261013130000:24-45`):
     - Sorts user ids so `user_a < user_b`.
     - Raises P0001 when `initiated_by` is not one of the two users.
     - Raises **CON02** 'Blocked relationship' when `messaging_blocked` is true.
     - Raises **CON04** when there are ≥10 log rows in the last 24 hours.
     - Inserts a `connection_request_log` row.
  3. `zz_safety_connections_guard` (P:565-586):
     - Identity columns are immutable.
     - The actor must be a participant (unless maintenance or cleanup).
     - Takes `lock_pair`.
     - Blocked pair → 42501.
     - On INSERT it requires `initiated_by=actor` and `status='pending'`, and sets `created_at := statement_timestamp()` and `responded_at := null`.
     - On UPDATE it only allows pending→accepted by the non-initiator on a non-revoked row, and sets `responded_at`.

  AFTER triggers:
  - `messaging_sync_connection` opens the direct chat on accept and closes it (`left_at`) when an accepted row is updated or deleted (`20261013125000:351-364`).
  - Push notifications: `push_on_connection_request` and `push_on_connection_accepted`. Both are skipped when the pair is blocked in either direction.
  - Realtime: `messaging_realtime_connection`.

**`social_connection_list() → jsonb`**, final at `20261029000100:69-81`
- Returns `{incoming: [{id, display_name, avatar_url, requested_at, mode}], sent: [same shape], connected: [{id, display_name, avatar_url, conversationId, mode}]}`.
- Ordered by `created_at desc, id`. `mode` is `friends`, `dating` or null.
- Filters:
  - The actor is a participant.
  - The row is accepted, or **both** users are `discoverable`.
  - `safety_pair_allowed`.
  - The connection is not revoked.
- `display_name` and `avatar_url` come from `social_private.person` (P:946-950). If `profile_audience` fails, the name is `"Account <uuid>"` and the avatar is null.
- `profile_audience` (P:940-945) passes for: self; `contact_allowed`; or a pending, non-revoked connection where the pair is unblocked and both users are discoverable.

**`friends_discovery_connection(target, action)`**, final at `20261029000100:30-50`
- Raises 25001, and 22023 when the action is not `request|accept`.
- Takes `friends_private.lock_pair` (`20261028000200:55-70`): `auth.users` FOR SHARE, then `social_private.lock_pair`, then account/detailed settings, location refs, assertions, places and friends preferences, all FOR SHARE.
- Raises 42501 when `friends_private.pair_allowed` fails. That check covers both users' eligibility, `safety_pair_allowed`, mutual age ranges, and distance within `min(radius)` (`20261028000200:35-53`).
- Raises FR409 when the relationship originated in Dating.
- Raises FR409 for a `request` while an incoming request is pending ('Accept the incoming request explicitly').
- Raises FR409 for an `accept` with nothing incoming.
- Then calls `social_connection`, and records mode `friends` only when the connection is new or already `friends`.

**`request_dating_connection(target)`**, final at `20261029000100:52-67`
- Raises 25001 and 22023.
- Takes `auth.users` FOR SHARE (ordered), then `dating_private.lock_eligibility` (P:2010-2018).
- Raises DL409 when `dating_private.rules_pair` fails. That check covers both users' eligibility, enabled, not banned, non-anonymous, not deleted, `safety_pair_allowed`, reciprocal targets, ages and radius (`20261029000300:70-93`).
- Raises DL409 when an existing relationship has origin `friends` or no recorded origin.
- Then calls `social_connection('request')` and `record_relationship_mode('dating')`.
- `record_relationship_mode` (`20261029000100:15-27`) raises P0001 'Relationship required' / 'Invalid relationship mode'. It raises 42501 when changing the mode on the same `connection_id`.

**`cancel_sent_request(target_in uuid, requested_at_in timestamptz) → boolean`** (`20261124000000:2-15`)
- Raises 22023 when target is null or self, or the timestamp is null.
- Takes `social_private.lock_pair`, so it can also raise 25001.
- Deletes the connection only when the actor is the initiator, the status is pending, and `created_at` matches **exactly** (microseconds).
- Returns `FOUND`. It does not refund the allowance and does not check blocks.

**`get_connection_request_allowance()`**: see section 3.

### 2.7 Block effects across the app [Safety §2]

Every surface below treats a block in **either** direction the same way.

| Surface | Behaviour | Citation |
|---|---|---|
| Connection request / accept | 42501 from RPC check, and from the guard trigger; CON02 in the before-insert trigger | P:795-796, P:573, `20261013130000:35` |
| Existing connection | Quarantined forever; `state='none'`; hidden from list and incoming count | P:552-554, P:781, `20261029000100:78-79` |
| Native DM send | `contact_allowed` false → 42501 'Contact unavailable'; `messaging_send_blocker` → MSG05 | P:844, `20261013125000:133-143` |
| Native DM history, inbox, unread | The other user's messages are hidden; `canSend=false`; name shown as "Account <uuid>"; the chat stays in the inbox | `20261013125000:73-76,195-215,233-251`, P:834 |
| Read receipts | Other user's `last_read_seq` shown as 0; `social_read` → 42501 | P:773, P:862 |
| Typing | Not sent to blocked users; requires `canSend` | `20261115040000:16-25` |
| Realtime | Recipients are filtered by `safety_pair_allowed`; a block insert/delete emits to both users | `20261115030000:33,43,62,108-111` |
| Push (message, request, accept, dating match) | Suppressed | `20261104060000:47-51,69-72`, `20261104060100:15-18,39-42` |
| Friends discovery and photos | `friends_private.pair_allowed` and `photo_private.audience` | `20261028000200:44,164-169`, `20261029000000:91` |
| Dating candidates, requests, photos | `rules_pair`; `ranking` uses `rules_pair`; captions use `rules_pair` | `20261029000300:86`, `20261028000100:108-118`, `20261116050000:200` |
| Active Friends groups | `pair_allowed` in roster validation (a group cannot form). Inside an existing group: both users stay members, but each other's new messages are hidden, names show as 'Member' and read positions as 0. `blockedIds` is given to the ranker | `20261028000300:118-129,137-140,216-217,514-521,566-567` |
| Event group queue | Block between the anchor and a peer → excluded from claim. Any block among members → proposal invalid, and completion raises PT409. Global SHARE lock on `blocks` | `20261009060000:187,202,302,473` |
| Legacy queue match, search, events | `get_queue_match` ranking; `search_people`; `get_events_with_interest` (host and interest count); `get_event_matches`; `get_recommended_meetups`; event-interest admission with a host block → 42501 | P:1767, P:1045, P:1096,1104, P:1159-1160, P:1205, P:999 |
| Event picks, Garden rewards | `contact_allowed` required | `20261128000000:80`, `20261105010000:22,35` |
| Legacy `dating_matches` | Every insert/update raises 42501 | P:589-598 |

**Unblock.**
- Restores filtering-only surfaces: discovery, candidates, search, history visibility and push.
- Does **not** restore the quarantined connection. Send, `canSend`, receipts, rewards and event picks stay denied, and the name stays "Account <uuid>". A new `request` returns 42501 because the revoked row still exists, even though `get` returns `none`.
- The only way back is for either user to delete the row with `social_connection('remove')` or `cancel_sent_request`; after that a fresh request works.
- The reverse block stays in force (shown in `tests/integration/sql/safety-owner-contact.sql:186-190` and `uuid-social.sql:73-81`).

### 2.8 Connection-request allowance [Safety §3]

- **Limit:** 10 per rolling 24 hours, per initiator, across all modes. Any INSERT into `connections` counts: Friends, Dating, or a direct `social_connection` request.
- **Accepts do not count.** An auto-accept via `request` is an UPDATE, so it does not count either.
- **No refunds:** cancel, remove or decline never give the allowance back.
- **Failed transactions** roll the log row back.
- **Enforced** by `trg_connections_before_insert` (`20261013130000:38-42`), using `count(log where initiated_by AND created_at > now()-interval '24 hours') >= 10`. It raises **CON04** 'Connection request rate limit exceeded'.
- **No per-initiator lock on this path**, so concurrent requests to different targets can exceed 10. The `aa_connection_request_allowance` trigger, which does take an advisory lock on `'connection-request-allowance:'||initiator`, is installed only when the log table did not already exist (`20261031000100:10,27-43`). That is not the case on this chain.
- **`get_connection_request_allowance()`** (`20261030000100:5-19`) returns `{limit: 10, used, remaining: max(0, 10-used), availableAt}`:
  - `used` counts log rows in the window.
  - `availableAt` is null unless `used >= 10`. Then it is the `created_at + 24h` of the 10th-newest row in the window (`ORDER BY created_at DESC OFFSET 9`), i.e. when `used` drops to 9.
  - It uses `now()` (transaction start).
  - Granted to `authenticated` only.

- **HTTP consequence:** CON04 → 429 `request_limit` on F10, F11 and D9.
- **Production:** if the legacy body is live (§0.1), the limit raises 42501, which maps to **403** ('This … connection is unavailable.') on those routes, and the allowance RPC is stale.
- **Rewrite decision:** pick one counter, and return 429 `request_limit`, which is what the frontend expects.

### 2.9 Search-location RPCs [Locations §1]

PP only runs on a fresh store. It returns early if the `safety_private` schema already exists and only checks that the signatures are present (PP:6-22). `20261113000000_adult_only_release.sql` touches nothing in this scope.

#### `public.get_friends_search_preferences() → jsonb` (PP:1321-1330)
- SECURITY DEFINER; execute granted to `authenticated` only. Uses `auth.uid()` directly (28000 if null).
- Returns `{"revision":<bigint>,"preferences":<jsonb>}`. With no row it returns `{"revision":0,"preferences":null}` and writes nothing.
- `setup_started` is **not** exposed.

#### `public.valid_friends_search_preferences(jsonb) → boolean` (PP:1244-1290)
Immutable; not executable by browser roles. It returns true only if all of the following hold:
- **Shape:** an object with exactly 5 keys: `ageMin`, `ageMax`, `radiusMiles`, `goals`, `searchArea`.
- **Numbers:**
  - `ageMin` and `ageMax` are JSON numbers, integer-valued, each 18–99, with `ageMin ≤ ageMax`.
  - `radiusMiles` is an integer-valued number, 1–100.
  - Integer-valued means `trunc(x)=x`, so `18.0` passes.
- **`goals`:**
  - An array of at most 20 strings.
  - Each string is at most 120 chars and has a non-empty `profile_language_key`.
  - Duplicates are rejected by exact C-collation match, not by language key.
- **`searchArea`:**
  - Must have `source ∈ {home, temporary}` and a `resolvedLocationRef` that is a string or null.
  - `home`: exactly 2 keys.
  - `temporary`: exactly 3 keys; `areaLabel` is a string of at most 120 chars with a non-empty language key.
  - A string ref must be 36 chars and match the z.uuid-style regex (version digit 1–8, variant 8/9/a/b, plus the nil and max UUIDs).
- **`profile_language_key`** (PP:225-254): trims a fixed set of whitespace code points, then applies a fixed case-fold table. It is not full Unicode case folding.

#### `public.save_friends_search_preferences(jsonb) → jsonb` (final definition PO:77-128; first definition PP:1333-1376)
- SECURITY DEFINER; execute granted to `authenticated`. 28000 if unauthenticated. 25001 unless the transaction is READ COMMITTED.
- **Input:** an object whose keys are a subset of `{expectedRevision, preferences, deferDiscovery}`.
  - `expectedRevision` and `preferences` are required.
  - If `deferDiscovery` is present it must be exactly `true`.
  - `expectedRevision` must be a JSON number.
  - `preferences` must pass `valid_*`.
  - Any failure → 22023 "Invalid Friends preferences".
- **Revision:** `expectedRevision` must be an integer with `0 ≤ r < 9007199254740991`, otherwise 22023 "Invalid or exhausted revision".
- **Ref check** (when `resolvedLocationRef` is non-null):
  1. If `source=home`: lock `profiles.location_city` FOR SHARE. A missing row or null city → 22023.
  2. Lock `friends_search_location_refs` FOR SHARE where `id=ref`, `user_id=actor` and `usable`. Not found → **22023** "Invalid location reference".
  3. The ref's `source` must equal the input source, and its `area_label` must equal (C collation) the home city for `home` or `areaLabel` for `temporary`. Otherwise 22023.
  - Lock order is profile → ref → preferences.
- **Write (CAS):**
  - `start_discovery := ref is not null AND NOT (input ? 'deferDiscovery')`.
  - `expectedRevision=0`: `INSERT (revision 1, setup_started=start_discovery) ON CONFLICT DO NOTHING`.
  - Otherwise: `UPDATE ... SET preferences, revision=revision+1, setup_started = setup_started OR start_discovery WHERE revision=expected`.
  - No row affected → **FP409**.
- **Trigger `friends_location_proof`** (BEFORE INSERT/UPDATE, PP:1708-1716):
  - Fires only if the ref is non-null.
  - `source=home` → label is `profiles.location_city` (FOR SHARE); otherwise `areaLabel`.
  - `NOT location_private.usable('friends', …)` → **LC409** "Search location unavailable".
  - In practice: 22023 means the ref row is wrong or missing; LC409 means the assertion expired or its proof was revoked.
- **Returns** `get_friends_search_preferences()`.
- **Side effects:** only `setup_started`. It does not touch `detailed_settings`, queues or active friends. `setup_started` gates discoverability (see §3).

#### `location_private.usable(mode, ref, actor, source, label) → boolean` (final definition GSL:30-45)
STABLE, SECURITY DEFINER, no grants. True iff all of the following hold:
- An assertion exists with matching `mode` and `id=ref` and `actor_id=actor`.
- The `<mode>_search_location_refs` row has `user_id=actor`, `usable=true`, `source=source_in` and `area_label=label_in`. Plain `=` here, not language-key.
- `issued_at ≤ statement_timestamp() < expires_at`.
- One of the per-method conditions:

| method | condition |
|---|---|
| `selected-area` | `source='temporary'` and a `map_selections(mode,id)` row exists. Device opt-in is not rechecked. |
| `device-reported` | `source='temporary'`, and `account_settings.settings` passes `detailed_settings_masters(...)` (exactly the 4 boolean keys) and `settings->'location'=true` |
| `geocoded-area` | place `enabled`, `verified_until>now`, ref lat/lon exactly equal place lat/lon; for `temporary`, `area_label=place.label`; for `home`, some alias has the same language key as `label_in` |

#### `public.get_search_location_receipt(mode text, ref uuid) → jsonb` (PP:1619-1631)
- STABLE, SECURITY DEFINER; `authenticated`.
- Invalid mode or null ref → 22023.
- Returns: `{id, mode, source, areaLabel, method, expiresAt: "YYYY-MM-DDTHH:MI:SS.USZ" (UTC, microseconds), usable}`.
  - `usable` is computed with label = current `profiles.location_city` for home and `area_label` otherwise.
- No coordinates. Expired receipts are still returned with `usable:false`.
- An assertion not owned by the actor, missing, or purged → **PT404**.

#### `public.search_location_places(query text) → jsonb` (PP:1632-1640)
- `authenticated`; calls `actor()`.
- Query is null, has length outside 1–120, or an empty language key → 22023.
- Returns `{"places":[{id,label,region}…]}` with at most 10 results, ordered `label, id`.
- Filters: `enabled AND verified_until>now AND (label ILIKE '%q%' OR any alias ILIKE '%q%')`. `%` and `_` in the query are **not escaped**.

#### `location_private.replay(request uuid, payload jsonb, actor uuid) → jsonb|null` (PP:1641-1653)
1. Requires READ COMMITTED (else 25001).
2. Takes `pg_advisory_xact_lock(hashtextextended('pebble.location.owner.v1:'||actor, 0))`.
3. If a `requests(actor, request_id)` row exists:
   - Fingerprint ≠ `sha256(convert_to(payload::text, 'UTF8'))` → **LC409** "Location request conflict".
   - Otherwise returns `get_search_location_receipt(prior.mode, prior.reference_id)`.
   - Replay happens before quota and expiry checks.
   - The fingerprint is over **jsonb text**, so key order and whitespace in the jsonb are canonicalized. The map ticket payload is a string inside it, so its bytes matter.
4. If no prior row, quota per actor across **both modes and all methods**: `requests` with `created_at` in the last 1 hour ≥ **10**, or in the last 24 hours ≥ **50** → **LC429**. Otherwise returns null.

#### `location_private.issue(...)` (PP:1654-1661)
- Generates `ref := gen_random_uuid()`.
- Inserts the `<mode>_search_location_refs` row (`usable=true`), the assertion (`issued_at=statement_timestamp()`), and the request (fingerprint as above).
- Returns the receipt.
- Coordinates are stored **as given**: double precision, no rounding or fuzzing, no PostGIS column.

#### `public.resolve_search_area(jsonb) → jsonb` (catalogue / home, PP:1662-1680)
- `authenticated`.
- **Input:** exactly 4 keys: `requestId`, `mode`, `source`, `placeId`. All strings; `mode ∈ {friends, dating}`, `source ∈ {home, temporary}`. Failure → 22023.
- Both IDs must pass `valid_uuid`, else 22023.
- **Steps:**
  1. If `source=home`: lock and read `profiles.location_city` FOR SHARE.
  2. `replay()`.
  3. Lock the place FOR SHARE (must be enabled and `verified_until>now`). Missing → **LC409** "Place unavailable".
  4. Home: city null, or no alias language-key-equal to the city → **LC409** "Home binding changed"; label = city. Temporary: label = `place.label`.
  5. Issue with the place's lat/lon, method `geocoded-area`, `expires_at = least(place.verified_until, now()+30 days)`, `accuracy` null.

#### `public.issue_browser_search_location(jsonb) → jsonb` (device, PP:1681-1695)
- `authenticated`.
- **Input:** exactly 7 keys: `requestId`, `mode`, `latitude`, `longitude`, `accuracyMeters`, `observedAt`, `consent`.
  - `consent` must be `true`.
  - Numbers are typed as numbers; `requestId` is a valid UUID.
  - `observedAt` is at most 40 chars and matches the ISO regex `YYYY-MM-DDTHH:MM[:SS[.f+]](Z|±HH:MM)`.
  - Cast errors → 22023.
- Range: lat in [-90, 90], lon in [-180, 180], `0 < accuracy ≤ 1000`, finite → else 22023.
- No valid masters or `settings.location≠true` (checked FOR SHARE) → **LC403**. This runs **before replay**.
- `replay()`.
- Stale check after replay: `observed < now-5min` or `observed > now+15s` → 22023.
- Issues with `source='temporary'`, label `'Current approximate location'`, exact coordinates, method `device-reported`, **expiry now+1 hour**, and the given accuracy.

#### `public.publish_search_location_place(jsonb) → void` (PP:1698-1706)
- Callable only when `current_setting('role')='pebble_location_catalog_publisher'`, else 42501. Execute is granted to that NOLOGIN role only.
- **Input:** exactly 9 keys: `id`, `label`, `region`, `aliases` (1–20 strings, each 1–120 chars with a non-empty key), `latitude`, `longitude`, `provenance`, `verifiedUntil`, `enabled`. Types are checked.
- Upserts on `id`, overwriting every column.
- **This is the only catalogue writer.** The catalogue starts empty, and nothing in the repo publishes places:
  - `scripts/start-matching-supabase.py:21` grants the role to postgres.
  - `scripts/demo-seed/sql.ts:11` only asserts that a Stony Brook place exists.
- `places` is also used by active-friends meeting places (FK from `active_friends_private`, `20261028000300_active_friends.sql:62`).

#### `public.confirm_map_search_location(jsonb) → jsonb` (GSL:46-90)
See §2.

#### `public.get_search_location_map(mode, ref) → jsonb` (GSL:91-103)
1. `authenticated`. Calls the receipt function, which can raise 22023 or PT404.
2. `usable≠true` → **LC409** "Selection expired".
3. Returns `{"center":{"latitude","longitude"},"areaLabel","usable":true}` with **exact** coordinates. Owner only; wrong mode or owner → PT404. It works for **any method**, not just `selected-area`.

#### `public.get_friends_runtime() → jsonb` (PP:2152-2157)
See §4.

#### Home vs temporary
- **Home:** catalogue-only (`resolve_search_area`). The label is bound to the current `profiles.location_city`, which must match a place alias by language key. Changing the home city makes refs unusable, because usable recomputes against the current city.
- **Temporary:** label = `place.label` (catalogue), `'Current approximate location'` (device), or the signed `areaLabel` (map). Device and map refs are always `temporary`.

### 2.10 Map ticket signing / verification and Google usage [Locations §2]

#### 2.10.1 Google Places usage (API side, `api/google-search-locations.ts`)

- **Construction** (`:28-35`):
  - The signing key must be 64 hex chars, else a startup error.
  - Either OAuth (`GOOGLE_MAPS_OAUTH_PROJECT`: ADC with scope `cloud-platform`, plus the `X-Goog-User-Project` header) or an API key (`X-Goog-Api-Key`).
  - When OAuth is configured, OAuth failures never fall back to the key.
- **Every Google request** (`:37-54`):
  - 8 s timeout.
  - A non-OK status of 429 → 429 'Location search is busy…'; other non-OK → 503.
  - Network or parse errors → 503.
- **`sessionToken`** = `base64url(HMAC-SHA256(key, owner+':'+mode+':'+clientToken))[0..32]` (`:36`). The client's uuid token is never sent to Google raw.
- **Suggestions** (`:57-64`):
  - `POST https://places.googleapis.com/v1/places:autocomplete` with `{input, includedRegionCodes:['us'], languageCode:'en', sessionToken}` and field mask `suggestions.placePrediction.placeId,suggestions.placePrediction.text.text`.
  - Keeps only entries that have a `placePrediction`, maps them to `{placeId, label: text.text}`, and returns the first 10.
  - Unparseable → 502.
- **Preview, place** (`:66-71`):
  - `GET https://places.googleapis.com/v1/places/{placeId}?sessionToken&languageCode=en` with field mask `id,location,addressComponents`.
  - The returned `id` must equal the requested `placeId`, else 502.
  - center = `location`; label = `areaLabel(components)`; `providerPlaceId` = the id.
- **Preview, pin** (`:72-88`): center = the client-supplied center.
  - With OAuth: `GET https://geocode.googleapis.com/v4/geocode/location/{lat},{lng}?languageCode=en` with field mask `results.placeId,results.addressComponents`.
  - With an API key: legacy `GET https://maps.googleapis.com/maps/api/geocode/json?latlng&language=en&key`. `status` must be `OK` or `ZERO_RESULTS`, else 503.
  - No results → 400 'Choose a nearby city or neighborhood on the map.'
  - The first result's place id and label are used.
- **`areaLabel(components)`** (`:16-23`):
  - The `country` short name must be `US`, else 400 'Choose an area in the United States.'
  - The area is the first present component among: neighborhood, sublocality_level_1, sublocality, locality, administrative_area_level_3, administrative_area_level_2. None → 400.
  - Label = `"{area.longText}, {admin_area_level_1.shortText}"` (the state is omitted if absent), truncated to 120 chars.
- **Ticket** (`:89-92`):
  - `payload` = `JSON.stringify` with the **exact key order** actorId, requestId (random uuid), mode, latitude, longitude, areaLabel, origin (`place-search` | `device-assisted` | `map-pin`), providerPlaceId, issuedAt, expiresAt (= issued + 10 min, ISO).
  - `signature` = hex HMAC-SHA256 of the payload.
  - The response is `{center, areaLabel, expiresAt, ticket}`.
- **Retention:** no query text is retained server-side. Google results are stored only when the user confirms (label, coordinates and place id in `map_selections`), which is why `GOOGLE_MAPS_STORAGE_APPROVED` gates the feature.

#### 2.10.2 SQL side [Locations §2]

**TS side** (`api/google-search-locations.ts:85-92`):
- `payload = JSON.stringify({actorId, requestId: crypto.randomUUID(), mode, latitude, longitude, areaLabel, origin, providerPlaceId, issuedAt, expiresAt})`.
  - `expiresAt = issuedAt + 10 minutes`.
  - `origin` is `place-search`, `map-pin` or `device-assisted`.
  - `areaLabel` is at most 120 chars, US only.
- `signature = HMAC-SHA256(hexdecode(SEARCH_LOCATION_SIGNING_KEY), payload)` as lowercase hex.
- The same key also derives Google session tokens: `HMAC(owner:mode:token)` base64url, sliced to 32 chars (line 36).

**Key storage:**
- **Table** `location_private.map_signing_key(singleton boolean PK CHECK(singleton), secret bytea NOT NULL CHECK(octet_length=32))` (GSL:7-9). Not vault, not a GUC.
- RLS is on, and all privileges are revoked, including from `service_role` (GSL:17).
- Installed manually by the DB owner: `insert into location_private.map_signing_key values(true, decode(:'signing_key_hex','hex'))` (`docs/google-search-locations.md:58-67`).
- The API gets the key from GCP secret `pebble-search-location-signing-key-$ENV:1` (`scripts/deploy-api.sh:35`, `bootstrap-gcp.sh:63`; env validated at `api/env.ts:21`).
- **No script provisions the key to the DB.** `scripts/doctor.mjs:70` says it does not verify the DB key.

**SQL verification, in order:**
1. `ticket_in` must be an object with exactly `{payload: string, signature: string}`. Payload is at most 4096 chars; signature matches `^[a-f0-9]{64}$` (lowercase only). Failure → 22023.
2. Read the secret FOR SHARE. Missing → **LC503** "Map resolver not activated".
3. `extensions.hmac(convert_to(payload,'UTF8'), secret, 'sha256') <> decode(sig,'hex')` → 22023. This is a plain bytea comparison and **not constant-time**.
4. Parse claims from `payload::jsonb`. Failure → 22023 "Invalid map claims". Required:
   - Exactly 10 keys.
   - `actorId` text equals `auth.uid()::text`, a case-sensitive text compare.
   - `mode ∈ {friends, dating}`; `origin` is one of the 3 values.
   - lat and lon are numbers.
   - `areaLabel` is a 1–120-char string with a non-empty language key.
   - `requestId`, `issuedAt` and `expiresAt` are only cast to uuid/timestamptz (no regex). `providerPlaceId` is **not type-checked**; it is stored as `->>` text and may be null.
5. Lat in [-90, 90], lon in [-180, 180], both timestamps finite, `expiry > issued`, `expiry ≤ issued + 10 minutes`. Failure → 22023 "Invalid map limits".
6. `replay(requestId, ticket_in, actor)`. Identical-ticket retries return the original receipt even after the preview expired. A different ticket with the same `requestId` → LC409. Quota → LC429.
7. Expiry and skew: `issued > now+15s` or `expiry ≤ now` → **LC409** "Map preview expired". No lower bound on `issuedAt` other than this.
8. `origin='device-assisted'` and `account_settings.settings->'location' ≠ true` → **LC403**. Unlike the device RPC, this does not check masters validity.
9. Insert a `<mode>` ref: `temporary`, the claim's `areaLabel`, exact lat/lon, `usable=true`.
10. Insert the assertion: method `selected-area`, `issued_at = statement_timestamp()`, **`expires_at = claim issuedAt + 29 days`**.
11. Insert `map_selections(mode, id, provider_place_id, origin)`.
12. Insert the request (fingerprint = `sha256(ticket_in::text)`).
13. Return the receipt.

**Purge** — `location_private.purge_map_locations() → integer` (GSL:108-133):
- No grants; operator or cron only.
- **Candidates:** `selected-area` assertions with `expires_at ≤ clock_timestamp()`, or `issued_at < now-24h` and not referenced by the owner's same-mode preferences (`friends_search_preferences.preferences` or `dating_owner_aggregates.search`, by `resolvedLocationRef = id`).
- For each candidate:
  1. Lock the ref row FOR UPDATE.
  2. Skip if it is not expired and is now referenced.
  3. Delete the requests (by `mode, reference_id`) and the assertion (`map_selections` cascades), then delete the ref row.
- Returns the count.
- **Cron:** `20261117030000_map_cache_purge_cron.sql` runs `cron.schedule('pebble-map-cache-purge', '*/15 * * * *', 'select location_private.purge_map_locations();')`, only if pg_cron exists.

### 2.11 Friends preferences save semantics [Locations §3]

- **Optimistic revision:**
  - Expected 0 inserts revision 1. A conflict, or an already existing row → FP409.
  - Revision `n` bumps to `n+1`.
  - API maps FP409 → 409 and LC409 → 400 (`api/friends-search-preferences.ts:15-16`).
- **`deferDiscovery`:** when true, `setup_started` is not set even with a ref. Without it, saving a non-null ref sets `setup_started=true`, and it is never cleared by a save. `setup_started` is later set by `start_friends_discovery()` (PO:276-286):
  - It requires `friends_discovery_enabled`, `matching_profile_ready` and `search_area_ready`, else FR409.
  - It sets `setup_started=true`, which fires the LC409 trigger again.
  - It returns the discovery status.
- **Effects of `setup_started`:**
  - `social_private.discoverable` and `friends_discoverable` (PO:178-195) require `friends_discovery_enabled` and either `legacy_discoverable` or (`matching_profile_ready` and `setup_started`).
  - `friends_private.eligible` requires `setup_started` and `search_area_ready`.
  - `get_friends_discovery_status` (PO:226-247) returns `reason` ∈ {`profile`, `age`, `discovery_off`, `preferences`, `location`}.
- **`friends_private.search_area_ready(person)`** (PO:197-214, VOLATILE):
  - A non-anonymous, non-deleted, non-banned user aged 18–99 (America/New_York date).
  - Valid prefs with a joined ref and assertion.
  - `proof.expires_at > clock_timestamp()`.
  - For geocoded areas, the place is enabled and verified now.
  - Plus `usable()`.
  - It is also used by `active_friends_private.eligible` and `event_group_private.profile_valid`.
- **Friends discovery defaults** (`20261029000200_friends_discovery_default.sql`, overridden by PO:288-302): missing `detailed_settings` defaults to `friendsDiscovery: true`, and also `datingDiscovery: true` in the final PO definition.

### 2.12 Friends runtime [Locations §4]

- Returns `{"available":true, "policy":"nearby-first-v1", "canJoin": exists(active_private.people() where person=actor)}`. `authenticated`; 28000 via `actor()`. Never redefined.
- **`active_private.people()`** (PP:1753-1760) yields one row per user where all of these hold:
  - A profile, an auth user, `friends_search_preferences`, and a ref row with `id=resolvedLocationRef` and `user_id=person`.
  - `social_private.friends_discoverable(person)` (final PO:190-195).
  - `valid_friends_search_preferences`.
  - `location_private.usable('friends', ref, person, source, home city or areaLabel)`.
- `friends_discoverable` expands to `discovery_allowed` (active, non-anonymous/deleted/banned; masters `discoverable=true`; adult by `dating_adult_on` in America/New_York; username and display name valid; bio ≤ 1000) and the `friendsDiscovery` setting (default true), plus either `legacy_discoverable` or (`matching_profile_ready` = at least 1 valid interest and at least 1 photo with JPEG, and `setup_started`).
- `canJoin` does **not** check queue membership, availability or schedule. It is the same predicate as the `join_queue('matchmaking')` and `get_queue_match` AQ409 guards (PP:1790, 1815).

### 2.13 Dating: where final definitions live [Dating §0]

Three late migrations patch function bodies by text-replacing them (`pg_get_functiondef` + `execute replace(...)`), so a plain search for `create or replace function` misses them:
- PC:126-157 makes `discovery_details` take a mode and points `project_dating_candidate` at mode `'dating'`.
- CP:209-218 replaces `'bio',p.bio` with the dating bio inside both `project_dating_candidate` and `find_dating_candidate`.
- PO:343 redefines `eligible` (this one is a normal `create or replace`).

| Object | Final definition |
|---|---|
| `dating_default_profile`, `dating_complete`, `valid_dating_search`, `dating_campus_date`, `dating_adult_on`, `get_dating_preferences`, `save_dating_preferences` | P:1399-1556 (never redefined) |
| `dating_clear_targets`, `dating_targets`, `dating_reciprocal_targets`, `valid_dating_profile`, `dating_private.rules_pair` | AT:13-94 (DR:19-29 versions are superseded) |
| `dating_location_resolved` | P:1718 (calls `location_private.usable`; final `usable` is GL:30) |
| `location_private.preference_guard` (trigger) | P:2022 |
| `dating_private.eligible` | PO:343 |
| `get_dating_runtime` | PO:350 |
| `dating_private.people`, `lock_eligibility`; `set_dating_enabled` | P:1987, P:2005; P:2031 |
| `find_dating_candidate` | P:2047, then bio patch CP:209 |
| `dating_private.ranking` | DR:108 |
| `get_dating_scoring_pool`, `dating_private.scoring_signals`, `get/save_dating_scoring_settings` | DR:31-106 |
| `project_dating_candidate` | DD:48, then PC:150-152 (mode `'dating'`), then CP:209 (bio) |
| `matching_private.discovery_details(uuid,uuid,text)` | built dynamically at PC:126-147; the 2-arg form at PC:161 is a wrapper that passes `'both'` |
| `request_dating_connection` | RM:52 |
| `matching_private.scoring_signals`, `get/save_matching_scoring_settings` | MS:21-77 |

### 2.14 Dating and scoring-settings RPCs [Dating §1]

**Common rules**
- Unless noted, an RPC is `security definer` with `search_path=''`, and `authenticated` is the only grant.
- "actor" means `safety_private.actor()` (P:2112). It raises **28000** if `auth.uid()` is null or the user is anonymous.
- The aggregate RPCs use `auth.uid()` directly, so they only reject a null uid; anonymous auth users get through (oddity).
- **25001** means the RPC refuses unless the transaction isolation is READ COMMITTED.

#### get_dating_preferences() → jsonb (P:1498)
- Caller: `auth.uid()`; null → **28000**.
- `asOf` = `dating_campus_date(transaction_timestamp())` = `(t at time zone 'America/New_York')::date`.
- Returns:
  ```
  {profileRevision, searchRevision, profile, search,
   eligibility:{asOf:"YYYY-MM-DD", adult, locationResolved},
   effectiveEnabled}
  ```
- With no aggregate row: revisions are 0, `profile` = `dating_default_profile()` (P:1399):
  ```
  {"gender":"","sexuality":"","intent":"","style":"","heightInches":null,
   "visibility":{"gender":false,"sexuality":false,"height":false},
   "clarifiedTargets":[],"enabled":false}
  ```
  and `search` = JSON `null`.
- `adult` = `dating_adult_on(profiles.birthdate, asOf)` (P:1463): false if the date is null, non-finite, out of range or after `asOf`; otherwise whole calendar years (MMDD comparison) ≥ 18.
- `locationResolved` = `location_private.usable('dating', ref, actor, source, label)`, where the label is `profiles.location_city` for source `home`, else `areaLabel`.
- `effectiveEnabled` = `enabled ∧ dating_complete ∧ adult ∧ locationResolved`. It does **not** include the discovery flags or photo/interest readiness, so it can be true while `canStart` is false.

#### save_dating_preferences(aggregate_in jsonb) (P:1514)
**Errors, in check order**
- **28000** if there is no uid; **25001** if not READ COMMITTED.
- **22023** if the input is not an object with exactly the 4 keys `expectedProfileRevision`, `expectedSearchRevision`, `profile`, `search`.
- **22023** "Invalid revision" if a revision is not an integer number with 0 ≤ n < 2^53-1.
- **22023** "Invalid Dating values" if `valid_dating_profile(profile)` or `valid_dating_search(search)` fails.

**Validation rules**
- `valid_dating_profile` (final AT:37):
  - exactly 8 keys;
  - `gender`, `sexuality`, `intent`, `style` are strings ≤120 chars, with a non-empty `profile_language_key` when non-empty;
  - `intent` ∈ {'', 'Long-term relationship', 'Long-term, open to short', 'Short-term, open to long', 'Something casual', 'Still figuring it out'};
  - `style` ∈ {'', 'Monogamy', 'Non-monogamy', 'Exploring my relationship style'};
  - `heightInches` is null or an integer from 24 to 107;
  - `visibility` has exactly the boolean keys `gender`, `sexuality`, `height`;
  - `enabled` is boolean;
  - `clarifiedTargets` is an array of ≤4 distinct strings, each ≤120 chars with a non-empty key, and is non-empty only if both `gender` and `sexuality` are non-empty (since AT, it is allowed even when the identity is "clear");
  - `enabled=true` requires `dating_complete`.
- `dating_complete` (P:1414): `gender`, `sexuality`, `intent` and `style` are all non-empty and `dating_targets` is not null.
- `valid_dating_search` (P:1452): either JSON `null`, or an object with exactly `ageMin`, `ageMax`, `radiusMiles`, `searchArea`, validated by `valid_friends_search_preferences` (P:1245) with `goals:[]`:
  - ages are integers 18–99 with min ≤ max; `radiusMiles` is an integer 1–100;
  - `searchArea` is `{source:'home', resolvedLocationRef}` (exactly 2 keys) or `{source:'temporary', areaLabel(≤120, non-empty key), resolvedLocationRef}` (exactly 3 keys);
  - `resolvedLocationRef` is null or a 36-char UUID matching the zod pattern.

**Locks, in order**
1. `profiles` row FOR SHARE (reads DOB and home city).
2. If a ref is given: `dating_search_location_refs` row (id = ref, user_id = actor) FOR SHARE. If missing or `dating_location_resolved` is false → **22023** "Invalid Dating location reference".
3. If `profile.enabled` and (not adult or ref is null) → **22023** "Dating eligibility incomplete".
4. Aggregate FOR UPDATE. If `coalesce(rev,0)` ≠ expected for either revision → **DA409**.

**Identity guard:** if a prior row exists with a non-empty `gender` or `sexuality`, and `gender` or `sexuality` changes, and the new `clarifiedTargets` ≠ `[]` → **22023** "Identity edit must clear clarification".

**Write**
- First save: insert with revisions (1,1), `on conflict do nothing`. A lost race → **DA409**.
- Otherwise: both revisions +1 on every save, even if only one part changed.
- The `dating_location_proof` BEFORE trigger (P:2022) re-checks `usable` → **LC409** "Search location unavailable".
- Table CHECKs (§6) could raise **23514**, but the RPC validation makes that unreachable.

**Returns:** `get_dating_preferences()`.

#### get_dating_runtime() (PO:350; stable; actor)
```
{available:true,
 aggregate: get_dating_preferences(),
 canStart: dating_private.eligible(actor),
 globalDiscovery: detailed_settings_masters(account_settings.settings)->>'discoverable'='true'  (false if no row),
 datingDiscovery: social_private.dating_discovery_enabled(actor)}
```
`dating_discovery_enabled` (PO:153) is `coalesce(detailed_settings.settings->>'datingDiscovery'::bool, true)`, so it is true when no row exists. `canStart` ignores `profile.enabled`.

#### set_dating_enabled(change_in jsonb) (P:2031; actor)
**Errors**
- **25001**.
- **22023** if the input is not exactly `{expectedProfileRevision, expectedSearchRevision, enabled:boolean}`, or a revision is not an integer from 0 to 9007199254740990.
- **DA409** if there is no row or a revision mismatches.
- **DL409** if `enabled=true` and not `eligible(actor)`.
- **LC409** from the trigger (see below).

**Locks:** `profiles` SHARE, `account_settings` SHARE, `detailed_settings` SHARE, the current dating ref SHARE, the aggregate FOR UPDATE.

**Write:** `profile.enabled := enabled`; both revisions +1, even if the value did not change.

**Trigger exemption:** when the update goes from enabled true→false and `search` is unchanged, the location check is skipped, so a user can opt out after their location expired. Going false→false with an expired ref raises **LC409** (oddity).

**Returns:** `get_dating_runtime()`.

#### find_dating_candidate(excluded_in jsonb) — legacy, non-scoring path (P:2047 + CP:209; volatile; actor)
**Errors:** **25001**; **22023** unless the input is an array of ≤50 **distinct**, valid UUID strings; **DL409** if the actor is not in `dating_private.people()` (enabled and eligible).

**Behavior**
1. Pick from `dating_private.ranking(actor)` minus the excluded ids, ordered by `distance_miles ASC, interest_count DESC, person ASC`, limit 1.
2. `lock_eligibility(actor, selected)`, then recompute ranking for that person. If it is gone → `{"candidate":null}`.
3. Return `{candidate:{…}}` with the same fields as `project_dating_candidate`, **without** `details` or `sharedAvailability`.

This path does **not** exclude existing connections (pending or accepted).

`ranking` (DR:108) is `people()` × `people()`, filtered by `rules_pair`:
- `distance_miles` = PostGIS geography `st_distance` / 1609.344;
- `interest_count` = number of distinct `profile_language_key` values shared between the two users' interests.

#### get_dating_scoring_pool(actor_in uuid, excluded_in jsonb) (DR:75; stable; grant `service_role` only)
**Errors**
- **42501** "Server scoring only" if `auth.role()` ≠ `'service_role'` (a JWT claim).
- **22023** if `excluded_in` is not an array of ≤50 valid UUID strings. Distinctness is **not** checked.
- **DL409** if not `eligible(actor_in)` or `profile.enabled` ≠ true.

**Query**
1. Take the viewer's current ref coordinates.
2. Candidate refs within the **viewer's** radius (`st_dwithin` on geography, using the GiST index).
3. Join to aggregates whose current ref is that row.
4. Exclude self, excluded ids, and **any** `connections` row for the pair (any status).
5. Apply `rules_pair(actor, d.user_id)`.
6. `ORDER BY distance, user_id LIMIT 100`. The cap applies after all filters.

**Returns**
```
{viewer: scoring_signals(actor),
 candidates: [scoring_signals(c) || {id, distanceMiles (raw double), viewerRadiusMiles, candidateRadiusMiles}]
             ordered by distance, id}   ([] if none)
```

**`dating_private.scoring_signals(p)`** (DR:35) = `matching_private.scoring_signals(p) || {intention: profile.intent}`.

**`matching_private.scoring_signals(p)`** (MS:56) returns `{interests, intervals}`:
- `interests`: raw `user_interests.text` values, sorted with `COLLATE "C"`; `[]` if none.
- `intervals` is `null` if the user has no `scoring_settings.time_zone`, otherwise `[{start,end}]` (`[]` if none) built like this:
  - For `day_offset` 0..14 (15 local days), with `d = (now() at tz)::date + offset`: every `availability` row where `dow = dow(d)` gives the wall-clock range `[d+start_time, d+end_time]`. `end_time` 24:00 means next midnight.
  - Convert to timestamptz in tz and clamp to `[statement_timestamp(), +14 days]`.
  - Drop empty ranges. Drop any range whose wall-clock start or end does not round-trip, i.e. falls in a DST spring-forward gap.
  - An ambiguous fall-back time resolves to the later, standard-offset instant (test `dating-rules.sql:142`).
  - Ranges are not merged. Output is sorted by start. Values are timestamptz in jsonb ISO format; the clamped start carries now's microseconds.

#### project_dating_candidate(target_in uuid) (final per the sources above; volatile; actor)
**Errors:** **25001**; **22023** if the target is null or self.

**Locks:** `auth.users` rows of both, FOR SHARE, ordered by id; then `lock_eligibility(actor, target)`.

If not `rules_pair`, or any `connections` row exists for the pair → `{"candidate":null}`. It never raises **DL409**, so the API's DL409 handling for projection is unreachable.

**Returns `{candidate:{…}}` with:**
| Field | Value |
|---|---|
| `id`, `name` | profile id, `display_name` |
| `age` | int years at the NY campus date |
| `city` | `location_city` (always exposed) |
| `bio` | `profile_customization.customization->>'datingBio'` if set, else `profiles.bio` |
| `avatar` | `profiles.avatar_url` if there is no `photo_private.photos` row, else null |
| `photoRevision` | `photos.revision` if `jpeg` is not null, else 0 |
| `interests` | sorted `COLLATE "C"` |
| `areaDistanceMiles` | `ceil(st_distance geography / 1609.344)::int` |
| `heightInches` / `gender` / `sexuality` | each shown only if the matching `visibility` flag is true, else null |
| `intent`, `style` | always shown |

It then merges in `discovery_details(actor, target, 'dating')`, which adds:
- `details`: `{education?, occupation?, languages?}`. Each field comes from `profile_details.facts` (row locked FOR SHARE) and is included only if `facts.visibility.X` is true, the value is non-empty, and `coalesce(profile_customization.audiences.X, 'both')` ∈ ('both', 'dating').
- `sharedAvailability`: `null` unless **both** users have `show_availability` set and a non-null `time_zone`. Otherwise:
  - Use the viewer's zone and build periods over 15 local days: late night 0–6, morning 6–12, afternoon 12–18, evening 18–24.
  - Find the first triple (viewer interval × target interval × period) whose intersection is ≥30 minutes, ordered by intersection start, then period label.
  - Return `{dayOfWeek (0=Sun), period, timeZone}`, or null if none.

#### request_dating_connection(target_in uuid) (RM:52; actor)
**Errors / steps, in order**
1. **25001**; **22023** if the target is null or self.
2. Lock `auth.users` of both FOR SHARE; `lock_eligibility`.
3. If not `rules_pair` → **DL409** "Dating connection unavailable".
4. If an existing `connections` row's `relationship_modes.mode` is `'friends'`, or a row exists with no recorded mode → **DL409**.
5. Call `public.social_connection(target, 'request')` (P:783), which can raise:
   - **42501** if a block exists, either side fails `social_private.discoverable` (PO:178), or the connection was revoked;
   - **42501** from the `social_discovery_admission` trigger;
   - **CON04** from `connections_before_insert` (`20261013130000:24`): 10 requests per 24h per initiator, counted in `connection_request_log` and shared with Friends. This count includes cancelled requests; the read-only view of it is `get_connection_request_allowance`, `20261030000100`;
   - **CON02** on a block (unreachable by this point).
6. `social_private.record_relationship_mode(actor, target, 'dating')` (RM:17): an upsert. It raises **42501** if the stored mode would change for the same connection.

**What `social_connection` does:**
- No row → insert a pending row with `initiated_by = actor`. The AFTER INSERT trigger `push_on_connection_request` (`20261104060000:81`) queues a `connection_request` push to the recipient if they have a device and there is no block. Dating requests **are** announced.
- Pending row initiated by the other person → set `accepted`. This is a **mutual like = connected**: the `messaging_sync_connection` trigger opens the direct conversation `source_key 'direct:<a>:<b>'` and joins both users, and `push_on_connection_accepted` notifies the initiator.
- Already sent or connected → no-op, so it is idempotent.

**Returns** `connection_state`: `{status:'sent'|'connected'|'incoming'|'none', conversationId}`.

#### get_matching_scoring_settings() / save_matching_scoring_settings(settings_in) (MS:21/28)
`get/save_dating_scoring_settings` are plain wrappers around these (DR:31-33). Both use the actor.

**get:** returns `{revision, timeZone, showAvailability}`, or `{"revision":0,"timeZone":null,"showAvailability":false}` if there is no row.

**save errors**
- **25001**.
- **22023** if the input is not exactly `{expectedRevision:number, timeZone:null|string, showAvailability:boolean}`, or the revision is not an integer from 0 to 2^53-2.
- **22023** "Invalid timezone" unless the zone is null, or (≤100 chars AND (`'UTC'` or contains `'/'`) AND exists in `pg_timezone_names`).
- Locks `profiles` FOR UPDATE; no profile row → **42501**.
- Locks the settings row FOR UPDATE; `coalesce(rev,0)` ≠ expected → **DA409**.

**save write:** upsert with `revision = expected+1` (first save gives 1). Returns `get`.

**Seeding:** `save_account` (PO:~64) also inserts `(rev 1, initialTimeZone, show false)` with `on conflict do nothing` when the basic profile is first completed.

### 2.15 Dating eligibility [Dating §2]

#### `dating_private.eligible(p)` (PO:343)
All of the following must hold:
- An aggregate row and a profile row exist.
- `social_private.discovery_allowed(p)` (PO:135):
  - `profiles.is_active`;
  - `auth.users`: `is_anonymous` false, `deleted_at` null, `banned_until` null or ≤ now;
  - an `account_settings` row with masters `discoverable='true'`;
  - adult at the NY campus date;
  - `username` 1–80 chars and `display_name` 1–120 chars, both with non-empty language keys;
  - `bio` ≤1000 chars.
- `dating_discovery_enabled(p)` (default true).
- `matching_profile_ready(p)` (PO:129): ≥1 valid interest AND a `photo_private.photos` row with non-null `jpeg`.
- `valid_dating_profile` ∧ `dating_complete`; adult (checked again).
- `search` ≠ null ∧ `valid_dating_search`.
- `location_private.usable('dating', ref, p, source, label)` (GL:30):
  - the ref row belongs to `p`, has `usable=true`, and `source`/`area_label` match;
  - an assertion exists with `issued_at` ≤ now < `expires_at`;
  - plus one method condition: `selected-area` (temporary only, with a `map_selections` row; 29-day expiry); `device-reported` (temporary only, account location setting = true; 1-hour expiry); or `geocoded-area` (place enabled and verified, coordinates equal the place's, temporary label = place label, home label matches a place alias by language key; ≤30-day expiry).

It does **not** check `profile.enabled`.

#### `dating_private.rules_pair(a, t)` (AT:70)
All of the following must hold:
- Both aggregates join their current ref row (ref id from the search, `user_id` matches); `a` ≠ `t`.
- Both `profile.enabled='true'`; both `eligible`.
- Neither is banned or anonymous; `deleted_at` is null for both.
- `safety_pair_allowed`: no `blocks` row in either direction (P:493).
- `dating_reciprocal_targets(a, t)` (AT:28): both genders non-empty, and each side's targets are `"all"` or contain the other's gender.
  - `dating_targets(p)`: null if `gender` or `sexuality` is empty; otherwise `dating_clear_targets(p)`, falling back to non-empty `clarifiedTargets`.
  - `dating_clear_targets` (AT:13) only applies when gender is 'Man' or 'Woman':

    | sexuality | targets |
    |---|---|
    | Straight / Heterosexual | the opposite gender |
    | Gay / Lesbian / Homosexual | `[own gender]` |
    | Bisexual / Pansexual | `"all"` |
    | anything else | null → falls back to `clarifiedTargets` |

    Other genders always use `clarifiedTargets`.
- Ages: `extract(year from age(campus_date, birthdate))` of the target is within the actor's [ageMin, ageMax], and vice versa.
- Distance: `st_dwithin(geography(ref_a), geography(ref_t), least(radius_a, radius_t) × 1609.344 m)`. Coordinates come from `dating_search_location_refs` lat/lon only, never from `profiles` or the device.

**Not included in `rules_pair`:** connection exclusion (the pool and projection add it; find and request do not) and excluded ids.

**`dating_private.people()`** (P:1987) = enabled ∧ eligible, plus the joined `auth.users` row and ref coordinates.

#### `lock_eligibility(a, b)` lock order (P:2005)
1. `social_private.lock_pair`: profiles FOR SHARE (by id), then `safety_private.lock_pair` (profiles KEY SHARE, then advisory xact lock `hashtextextended('pebble.safety.pair.v1:'||least||':'||greatest, 0)`).
2. `account_settings` SHARE.
3. `detailed_settings` SHARE.
4. Dating refs SHARE.
5. `location_private.assertions` SHARE.
6. `location_private.places` SHARE.
7. Aggregates SHARE.

Each step is ordered by id.

### 2.16 Dating API usage and `showAvailability` [Dating §3–4]

- `api/dating-live.ts:39` uses `get_dating_scoring_pool` + `project_dating_candidate` when the service-role scoring transport is configured, otherwise `find_dating_candidate`.
- `rankedDatingCandidate` (`api/matching/dating-recommendations.ts:29`) projects the top 3.
- `rankedDatingBatch` (`api/matching/dating-recommendations.ts:52`) projects up to the first 20, three at a time; `algorithmVersion` is `'dating-rules-v1'`.

**`showAvailability`:**
- Only gates `discovery_details.sharedAvailability` (Friends and Dating projections) and the active-friends `commonWindow` (`20261028000300:198`).
- `time_zone` alone, with no `showAvailability`, is what drives `intervals` for scoring.

### 2.17 Legacy queue [Friends/Active §5]

**Table and RPCs**
- `queue_entries(profile_id uuid PK → profiles on delete cascade, queue_type text check in ('matchmaking','downtime','dating'), joined_at timestamptz default now())`, with index `(queue_type, joined_at)` (20260925000000_init_schema.sql:107). All grants are revoked (PP:906); the old RLS policies remain but are inert.
- **`join_queue(qtype)`** (final PP:1810; authenticated)
  - qtype must be `matchmaking` or `downtime`, else `42501`.
  - For matchmaking: profile FOR SHARE, and the actor must appear in `active_private.people()`, else **`AQ409`**.
  - Then upsert, which resets `joined_at`.
  - Trigger `social_queue_admission` (PP:977) runs before insert and update:
    - Skipped in maintenance mode.
    - Profile must be the actor and the type `matchmaking` or `downtime`, else `42501`.
    - Requires `discoverable`, plus `friends_discoverable` for matchmaking, else **`PF409`**.
    - Sets `joined_at = statement_timestamp()`.
  - Returns void.
- **`leave_queue()`** (PP:1014): deletes the caller's row; returns void.
- **`get_queue_status()`** (PP:1030): one row `(my_queue, others_in_my_queue = null)`. The count is deliberately withheld.
- **`get_queue_match()`** (PP:1781): returns ≤1 row with the legacy 17 columns.
  - READ COMMITTED required.
  - Not queued → **`AQ409`**. Queued type ≠ matchmaking (downtime or legacy `dating`) → **`AQ503`**. Actor not in `people()` → **`AQ409`**.
  - Ranking (`active_private.ranking`, PP:1761), over people queued as matchmaking:
    - `safety_pair_allowed` and reciprocal age.
    - **Haversine** distance (R = 6371.0088 km / 1.609344) ≤ least radius, plus an epsilon.
    - Ordered by distance, then shared-interest count (language-key normalized) desc, then same-dow wall-clock overlap seconds desc, then id.
  - Then the lock suite (pair, settings, queue, refs, proofs, places, prefs FOR SHARE) and a recheck; failure returns 0 rows.
  - Row values: `match_score = null`, `shared_windows = null`, event columns null, `overlap_minutes = floor(sec/60)`.
  - **No side effects** (no connection, no dequeue). Existing connections are not excluded.
- **`active_private.people()`** (PP:1752): `friends_discoverable` ∧ valid prefs ∧ `location_private.usable` (with the ref owned by the user).
- **Verdict:** matchmaking is functional as a manual one-shot lookup. Downtime can be joined but results are stubbed (`AQ503`). Dating queue entry is refused.
- API mapping (api/matchmaking.ts:235–237, 294): AQ409 → 409, AQ503 → 503, PF409 → 409.

### 2.18 Matching notifications [Friends/Active §6]

- Table `event_group_private.notifications` (EGQ:50–59): `id uuid PK default gen_random_uuid()`, `proposal_id → proposals on delete cascade`, `actor_id → profiles on delete cascade`, `read_at timestamptz`, `created_at default clock_timestamp()`, `unique(proposal_id, actor_id)`, FK `(proposal_id, actor_id) → members on delete cascade`, index `(actor_id, created_at desc, id)`.
- **Only source**: `complete_event_group_job` (EGQ:480) inserts one row per proposal member. This is the event-group worker, gated by `event_group_private.settings.scoring_enabled` (default false). Active Friends creates **no** notification rows.
- **`get_matching_notifications()`** (EGQ:268; authenticated, `28000` if unauthenticated):
  - Takes the actor's rows where `proposal_valid(proposal)`, ordered `created_at desc, id`, LIMIT **200**.
  - Returns `{notifications:[{id, eventId: listing_id, proposalId, title:'Group proposal to review', readAt, createdAt}], unreadCount}`. `unreadCount` is computed only within those 200.
- **`mark_matching_notification_read(id)`** (EGQ:280): locks the listing FOR UPDATE and sets `read_at = coalesce(read_at, now)` only when the notification is the actor's and still valid. It always returns the feed; missing, foreign or stale IDs are silently ignored.
- `proposal_valid` (EGQ:189) requires: proposal active; listing is an event with status active/rescheduled and has not started; listing fingerprint unchanged; members complete; queue entries active at the same revision; `profile_valid` (final PO:305) and profile fingerprint unchanged; no blocks among members; no connection between the anchor and any member.

**Notification generation summary:**
- The only notification rows are written by the event-group worker's `complete_event_group_job`: one per member when a 2–4-person event-group proposal forms.
- Active Friends, Friends and Dating create **no** matching notifications.
- Connection requests, accepts and messages use **push** through the separate push domain triggers (`20261104060000`, `20261104060100`), not this feed.

---

## 3. Background work

### 3.1 Active Friends matching cycle (API process)

**`runActiveFriendsCycle(worker)`** (`api/matching/active-worker.ts:25-42`). All RPCs use the service role with a 5 s timeout and no retry.
1. No worker → `{state:'paused'}`.
2. `sweep_active_friends()` must return exactly `{ok:true}`.
3. `claim_active_friends_job()`. A null result → `idle`.
4. Parse with `ActivePoolSchema`. Any failure in steps 2–4 → `uncertain`.
5. `selection = chooseActiveGroup(pool)` (§2.5.4).
6. `finish_active_friends_job(unitId, leaseToken, selection|null)` → `{state, processed}`.
7. If finish throws or returns a malformed result, call `reconcile_active_friends_job(unitId)` **once**; never resubmit. If that also fails → `uncertain`.

**Triggers:**
- Inline from the API: after `join` or `ready` returns `queued`, and on `POST /check`.
- The CLI `api/active-friends-worker-main.ts`: up to 10 cycles within 20 s; stops on `idle`; exits with code 1 on `uncertain`; logs `{cycles, reserved, state}`. It is only run by `pnpm demo matchmaking-once` (`scripts/demo.mjs:17`).
- **No Cloud Run job or scheduler runs it** (`scripts/deploy-workers.mjs:24-25` schedules only push-dispatcher and the event-group worker). A queued user is matched only when someone, possibly another user, triggers a cycle.

**Rewrite risk:** matching liveness depends on traffic. Decide whether the rewrite schedules this cycle.

### 3.2 Database-scheduled and other jobs [Friends/Active §8, Safety §6, Locations §6]

- **pg_cron job** `pebble-active-friends-expiry-v1`, every minute, runs `select active_friends_private.maintenance();` (AF:639–644). It is installed only if `cron.schedule` exists at migration time; pg_cron is created in 20261016130000_hosted_services.sql:2. The migration **raises** if a job with that name already exists. It does **not** sweep or match.
- **No scheduled matcher in practice.** `scripts/deploy-workers.mjs:24–25` schedules only `push-dispatcher` (every minute) and `event-group-worker` (every 2 min). There is no Cloud Run job or scheduler for `active-friends-worker-main.ts`. Matching runs:
  - Inline in the API: after join or ready returns `queued`, and on `POST /check` (api/active-friends.ts:46–54). Each is one cycle: sweep, claim, TS selection, finish, and reconcile on error.
  - Manually via `pnpm demo matchmaking-once`, which runs ≤10 cycles within a 20 s budget (scripts/demo.mjs:17). The docs recommend scheduling this externally.
- Concurrency control:
  - Anchor selection uses `SKIP LOCKED` plus a 30 s lease token.
  - `finish` re-locks units in id order and re-validates.
  - One `occupancy` row per user, enforced by PK, prevents double assignment.
  - Per-actor advisory locks for commands and sends.
  - Pair locks via `friends_private.lock_pair` / `safety_private.lock_pair`.
  - `expire_due` and `sweep` use `SKIP LOCKED` with LIMIT 100.

- **There are no safety or social purge jobs.** Reports, `revoked_connections` and `connection_request_log` are kept forever. The only cleanup is FK cascades:
  - Deleting a reporter's auth user **deletes their reports**.
  - Deleting a profile cascades to blocks, connections and relationship modes, using the guard's cleanup branch.
- **`safety_private.maintenance()`** (P:516-521) is not a job. It is a trigger-bypass predicate: true when the current role is not anon or authenticated **and** the `session_user` is a superuser or has BYPASSRLS.
- **Other cron jobs:**
  - `pebble-active-friends-expiry-v1` runs every minute (`20261028000300:640-642`). It expires proposals and deletes commands, closed proposals and finished units older than 30 days (`:604-613`).
  - The rest (dining, sbengaged, map cache) are outside this scope.

- `pebble-map-cache-purge` runs every 15 minutes (`*/15 * * * *`), but only where pg_cron exists.
- Nothing purges `geocoded-area` or `device-reported` assertions, refs or requests, nor `selected-area` request rows outside the purge. Expiry is enforced lazily by `usable` checks.

**For the rewrite (pg_cron → app scheduler):**

| Job | Schedule | Runs |
|---|---|---|
| `pebble-active-friends-expiry-v1` | every minute | `active_friends_private.maintenance()` |
| `pebble-map-cache-purge` | every 15 min | `location_private.purge_map_locations()` |

Each needs single-flight execution or row locking (`SKIP LOCKED`) as today.

**Event-group worker** (Cloud Run, every 2 min) produces notifications. It is owned by `social-events.md`.

---

## 4. Data model (final state)

★ = user data that must be migrated from production. Every table below has RLS on and no browser grants; access is through RPCs only, except where noted.

### 4.1 Friends / Active Friends / queue / scoring [Friends/Active §7]

**`active_friends_private`** (RLS on, all grants revoked, AF:10–87):

| Table | Columns and constraints | Notes |
|---|---|---|
| `policy` | Singleton, see §4 | Configuration |
| ★ `groups` | `id uuid PK`; `name text 1–80` nullable; `target_size int 2–9`; `revision bigint default 1`; `next_seq bigint default 1 check 1..2^53−1`; `created_at` | |
| ★ `group_members` | `group_id → groups` (no cascade); `user_id → auth.users on delete cascade`; `join_seq bigint default 1`; `read_seq bigint default 0`; `left_at timestamptz`; `maximum_size int 2–9`; PK `(group_id, user_id)` | Index `active_group_owner(user_id, group_id) where left_at is null`. Trigger `active_group_roster_changed` AFTER DELETE or UPDATE OF left_at. Realtime triggers. |
| ★ `messages` | `id uuid PK`; `group_id → groups`; `seq bigint`; `sender_id → users on delete set null`; `body 1–2000`; `request_id uuid`; `created_at`; unique `(group_id, seq)`; unique `(sender_id, request_id)` | |
| `ready` | `(group_id, user_id)` PK, `revision bigint`; user FK cascades | |
| `units` | Columns per AF:35; check `min ≤ preferred ≤ max` | Unique `active_friends_one_group_search(group_id) where state in (queued, reserved)`; index `active_friends_fifo(queued_at, id) where state='queued'` |
| `unit_members` | `(unit_id → units cascade, user_id → users cascade)` PK | Index `active_unit_owner(user_id, unit_id)` |
| `occupancy` | `user_id PK → users cascade`, `unit_id → units` | |
| `proposals` | `id`, `group_id`, `algorithm_version`, `state`, `starts_at`/`ends_at` (check end > start), `place_id → location_private.places`, `expires_at`, `closed_at`, `created_at`, `formed_group → groups` | Index `active_friends_expiry(expires_at) where state='reserved'` |
| `proposal_members` | `(proposal_id → cascade, user_id)` PK — `user_id` has **no FK**; `unit_id → units`; `response`; `responded_at` | |
| `commands` | PK `(actor_id → users cascade, request_id)`; `payload jsonb`; `result jsonb`; `created_at` | Index `(created_at)` |

- `units`, `proposals`, `occupancy` and `commands` are transient; drain them or carry live rows across. Groups, members and messages carry FIFO-independent history and must be kept.
- Extra indexes: `active_meeting_places_geog` (gist on `location_private.places` geography, where enabled; AF:19); `friends_discovery_location_gist` (gist on `friends_search_location_refs` geography; FD:76).

**Other schemas and tables**

| Table | Definition | Notes |
|---|---|---|
| ★ `matching_private.scoring_settings` | `user_id PK → users cascade`, `revision bigint 1..2^53−1`, `time_zone text` nullable, `show_availability bool default false` (SIG:12) | Seeded by `save_account` on basic-profile completion with `initialTimeZone` (PO:64). Set via `save_matching_scoring_settings`, which raises `DA409` on a revision conflict. |
| ★ `public.friends_search_preferences` | `user_id PK`, `revision`, `preferences jsonb check valid`, **`setup_started bool not null default false`** (PP:1309, PO:74) | |
| ★ `public.friends_search_location_refs` | `id PK`, `user_id`, `source`, `area_label`, `latitude`, `longitude`, `usable` (PP:1297) | |
| ★ `social_private.relationship_modes` | `(user_a, user_b)` PK with a<b, both → profiles cascade; `connection_id bigint unique → connections set null`; `mode friends|dating` (RM:114) | |
| ★ `public.connection_request_log` | `(initiated_by → users cascade, created_at)`, index `(initiated_by, created_at)` | Rolling 24 h allowance |
| ★(low) `public.queue_entries` | See §5 | |
| ★(low) `event_group_private.notifications` | See §6 | |

`friends_private`, `active_private` and `matching_private` (apart from `scoring_settings`) hold functions only.

### 4.2 Locations [Locations §5]

**`location_private.places`** (PP:1575-1584)
- **Columns:**
  - `id uuid PK`
  - `label text` (1–120 chars, non-empty key)
  - `region text` (≤120)
  - `aliases text[]` (1–20 entries, no nulls)
  - `latitude double precision` (-90..90)
  - `longitude double precision` (-180..180)
  - `provenance text` (1–250)
  - `verified_until timestamptz` (finite)
  - `enabled boolean`
- **Indexes:** GiST `active_meeting_places_geog` on `st_makepoint(lon,lat)::geography WHERE enabled` (`20261028000300:19`).
- RLS on; no grants. Reviewed catalogue data, **not user data**, but must be migrated.

**`location_private.assertions`**
- **Columns:**
  - `mode text` (`friends`|`dating`)
  - `id uuid`
  - `actor_id uuid` → `auth.users` ON DELETE CASCADE
  - `method text` (`geocoded-area`|`device-reported`|`selected-area`)
  - `issued_at timestamptz`
  - `expires_at timestamptz` (both finite, `expires > issued`)
  - `place_id uuid` → places
  - `accuracy_meters double precision`
- **Keys:** PK `(mode, id)`.
- **Evidence check** (GSL:22-26):
  - geocoded-area: place set, accuracy null
  - device-reported: place null, accuracy between 1e-6 and 1000
  - selected-area: both null
- **User data.**

**`location_private.requests`**
- **Columns:**
  - `actor_id uuid` → `auth.users` CASCADE
  - `request_id uuid`
  - `fingerprint bytea`
  - `mode text`
  - `reference_id uuid`
  - `created_at timestamptz` (default `statement_timestamp()`)
- **Keys:** PK `(actor_id, request_id)`; FK `(mode, reference_id)` → assertions (no cascade).
- No other index. **User data**, and the quota windows depend on it.

**`location_private.map_selections`** (GSL:10-14)
- **Columns:**
  - `mode text`
  - `id uuid`
  - `provider_place_id text` (nullable)
  - `origin text` (`place-search`|`map-pin`|`device-assisted`)
- **Keys:** PK `(mode, id)`; FK → assertions ON DELETE CASCADE.
- **User data.**

**`location_private.map_signing_key`**: singleton secret (see §2). Operator secret; re-provision it.

**`public.friends_search_location_refs`** (PP:1297-1307) and **`public.dating_search_location_refs`** (PP:1471-1481)
- **Columns** (identical in both):
  - `id uuid PK`
  - `user_id uuid` → `auth.users` CASCADE
  - `source text` (`home`|`temporary`)
  - `area_label text` (≤120, non-empty key)
  - `latitude double precision`
  - `longitude double precision`
  - `usable boolean`
- **Indexes:** GiST geography indexes `friends_discovery_location_gist` (`20261028000200:76`) and `dating_rules_location_gist` (`20261028000100:42`). **No index on `user_id`.**
- RLS on; all privileges revoked. `usable` is always inserted true and nothing sets it false. **User data, with exact coordinates.**

**`public.friends_search_preferences`** (PP:1309-1314, plus PO:74-75)
- **Columns:**
  - `user_id uuid PK` → `auth.users` CASCADE
  - `revision bigint` (1..2^53-1)
  - `preferences jsonb CHECK valid_friends_search_preferences`
  - `setup_started boolean NOT NULL DEFAULT false`
- `setup_started` was added with default true, so **pre-existing rows got true**, then the default was flipped.
- **Trigger:** `friends_location_proof`.
- RLS on; no grants. **User data.**

**Other:** `dating_owner_aggregates` also has the `dating_location_proof` trigger (PP:1717). Role `pebble_location_catalog_publisher`: NOLOGIN, no schema usage.

### 4.3 Dating [Dating §6]

**`public.dating_owner_aggregates`** (P:1482) — **user data, needs production migration**
- Columns:
  - `user_id uuid` PK, FK `auth.users` ON DELETE CASCADE;
  - `profile_revision bigint`, `search_revision bigint`, each CHECK 1..2^53-1;
  - `profile jsonb` CHECK `valid_dating_profile`;
  - `search jsonb` CHECK `valid_dating_search`;
  - CHECK `NOT enabled OR search.searchArea.resolvedLocationRef IS NOT NULL`.
- RLS on, no grants. Trigger `dating_location_proof` BEFORE INSERT/UPDATE. No secondary indexes.
- Rows written before AT may hold `clarifiedTargets` that the old validation allowed. DR:23 ran a one-time UPDATE that paused (enabled=false, revisions +1) every enabled row with empty `clarifiedTargets`.

**`public.dating_search_location_refs`** (P:1473) — **user data (precise coordinates)**
- Columns:
  - `id uuid` PK (no default; set to `gen_random_uuid()` by the issuer);
  - `user_id` FK `auth.users` CASCADE;
  - `source text` CHECK in ('home', 'temporary');
  - `area_label text` CHECK ≤120 chars and non-empty language key;
  - `latitude`/`longitude` double, range-checked;
  - `usable boolean` NOT NULL.
- GiST index `dating_rules_location_gist` on `st_setsrid(st_makepoint(lon, lat), 4326)::geography` (DR:42). No `user_id` index.
- Proofs live in `location_private.assertions` (mode `'dating'`, id) and `map_selections`. `purge_map_locations` runs from cron every 15 minutes and deletes expired or unused selected-area refs.

**`matching_private.scoring_settings`** (MS:12) — **user data**
- Columns: `user_id` PK, FK `auth.users` CASCADE; `revision bigint` CHECK 1..2^53-1; `time_zone text` nullable (no DB constraint; validated only by the RPC); `show_availability bool` NOT NULL default false.
- RLS on, no grants.

**`social_private.relationship_modes`** (RM:5) — **user data**
- Columns: `user_a`/`user_b` FK `profiles` CASCADE, PK (a, b), CHECK a < b; `connection_id bigint` UNIQUE, FK `connections` ON DELETE SET NULL; `mode` CHECK in ('friends', 'dating').
- The row survives removal of the connection.

**`public.dating_matches`** (init_schema:194) — **legacy, dead**
- Columns:
  - `id bigint identity` PK;
  - `user_a`/`user_b uuid` FK `profiles` CASCADE (nullable);
  - `status` CHECK in (pending, matched, ended), default pending;
  - `initiated_by` FK `profiles` NOT NULL (no ON DELETE);
  - `created_at`, `responded_at`, `ended_at`;
  - UNIQUE (a, b), CHECK a < b.
- Indexes on `user_a`, `user_b`, `status`.
- Why it is dead:
  - The BEFORE trigger `safety_dating_guard` (P:589-598) **always raises 42501** on INSERT/UPDATE.
  - All grants are revoked (P:663).
  - The legacy RPCs (`get/request/accept/end_dating_match`, `person_dating_score`) are revoked (P:676, P:924) and unused outside `src/types/database.ts`.
  - The `push_on_dating_match` trigger (`20261104060100:51`) can never fire.
- Archive or drop the historical rows; do not port.

**Also touched, owned by other scopes:** `connections`, `connection_request_log`, `profile_customization.customization.datingBio` and `.audiences`, `profile_details.facts`, `photo_private.photos`, `availability(profile_id, dow 0-6, start_time, end_time time, start<end)`.

### 4.4 Safety and social [Safety §5]

- ★ **`public.blocks`** (`20260925000000:163-168`)
  - Columns: `blocker_id uuid FK profiles ON DELETE CASCADE`, `blocked_id uuid FK profiles ON DELETE CASCADE`, `created_at timestamptz default now()` (nullable; the trigger sets it).
  - PK `(blocker_id, blocked_id)`. No self-block CHECK; `lock_pair` rejects self-blocks. No index on `blocked_id`.
  - RLS is on with the old own-row policies, but all table and column grants are revoked from anon and authenticated (P:662-684).
  - Triggers: `safety_blocks_guard` (BEFORE I/U/D) and `messaging_realtime_block` (AFTER I/D).
- ★ **`safety_private.revoked_connections`**: `connection_id bigint PK` with **no FK** (P:522). Must be migrated, otherwise unblocked pairs get contact back.
- ★ **`safety_private.reports`** (P:526-534)
  - Columns: `actor_id uuid NOT NULL FK auth.users ON DELETE CASCADE`, `request_id uuid NOT NULL`, `id uuid unique default gen_random_uuid()`, `target_id uuid NOT NULL` (no FK), `reason text` (CHECK on the 5 values), `context text` (CHECK length ≤1000), `received_at timestamptz default statement_timestamp()`.
  - PK `(actor_id, request_id)`. Index `safety_reports_actor_time(actor_id, received_at)`.
  - RLS on, no grants.
- ★ **`public.connection_request_log`** (`20261013130000:12-19`)
  - Columns: `initiated_by uuid NOT NULL FK auth.users ON DELETE CASCADE`, `created_at timestamptz NOT NULL default now()`. No PK.
  - Index `(initiated_by, created_at)`. RLS on. Only `service_role` has select/insert/delete.
- ★ **`public.connections`** (`20260925000000:118-131`)
  - Columns: `id bigint identity`, `user_a` / `user_b` (FK profiles cascade), `status` (`pending|accepted`), `initiated_by` (FK profiles, no cascade), `created_at`, `responded_at`.
  - Constraints: UNIQUE `(user_a, user_b)`, CHECK `user_a < user_b`, CHECK that the initiator is a participant.
  - Browser grants revoked (P:662-684).
- ★ **`social_private.relationship_modes`** (`20261029000100:5-13`)
  - Columns: `user_a`, `user_b` (FK profiles cascade), `connection_id bigint UNIQUE FK connections ON DELETE SET NULL`, `mode` (`friends|dating`).
  - PK `(user_a, user_b)`, CHECK `user_a < user_b`.
- ★ **`social_private.send_requests`** (native, P:722-729): `actor_id` (FK auth.users cascade), `request_id`, `message_id uuid FK messages cascade`, PK `(actor_id, request_id)`.
- **Schemas:** `safety_private` and `social_private` have all privileges revoked from public, anon and authenticated (P:497-498, P:720-721). All helper functions in them are revoked as well.
- **Inputs read by these rules:** `account_settings.settings`, `detailed_settings.settings` (`friendsDiscovery` / `datingDiscovery`), `friends_search_preferences.setup_started` (`20261116030000:74-75`), and `dating_owner_aggregates.profile.enabled`.

### 4.5 Migration notes for the rewrite

**Production schema differs from the migration chain** (§0.1). Introspect the live database (`pg_dump --schema-only`) before writing migration ETL. In particular:
- `conversations` / `messages` are bigint in production, with `social_private` id-mapping tables.
- Confirm which `connections_before_insert` body is live.

**Must migrate ★, preserving ids:**
- `blocks`, `safety_private.reports`, `safety_private.revoked_connections` (without it, blocked-then-unblocked pairs regain contact).
- `connections`, `connection_request_log`, `social_private.relationship_modes`.
- `friends_search_preferences` (including `setup_started`).
- `friends_search_location_refs`, `dating_search_location_refs`, and `location_private.assertions`, `requests` and `map_selections` (preferences point at refs by id; without the assertions, every saved area becomes unusable).
- `dating_owner_aggregates` (revisions must carry over; the clients send `expected*Revision`).
- `matching_private.scoring_settings`.
- Active Friends `groups`, `group_members` and `messages` (seq and `join_seq` / `read_seq` semantics).

**Catalogue / config:**
- `location_private.places`.
- `active_friends_private.policy`.
- `event_group_private.settings`.
- `location_private.map_signing_key`: a secret; re-provision it from the GCP secret.

**Transient, can be drained:**
- Active Friends `units`, `unit_members`, `occupancy`, `proposals`, `proposal_members`, `ready` and `commands` (or carry the live rows over).
- `queue_entries`.
- `event_group_private.notifications`.

**Dead, do not port:** `public.dating_matches` (archive it).

**Precision:**
- Coordinates are `double precision`, used through PostGIS `geography`.
- Distances use the WGS84 spheroid (`ST_Distance` / `ST_DWithin` on geography). Without PostGIS, results differ slightly near radius edges (§5.3).

---

## 5. Cross-domain coupling and open questions

### 5.1 Inputs owned by other domains (read by these rules)

**Accounts / profile** (`account-profile.md`):
- `profiles`: `is_active`, `birthdate`, `username`, `display_name`, `bio`, `location_city`, `avatar_url`.
- `auth.users`: `is_anonymous`, `deleted_at`, `banned_until`.
- `account_settings.settings`: the 4 master booleans `notifications`, `availability`, `discoverable`, `location`.
- `detailed_settings.settings`: `friendsDiscovery` / `datingDiscovery`.
- `user_interests`.
- `availability(profile_id, dow, start_time, end_time)`.
- `photo_private.photos(jpeg, revision)`.
- `profile_details.facts` (education, occupation, languages and their visibility).
- `profile_customization` (`datingBio`, per-field `audiences`).
- `save_account` seeds `scoring_settings` with `initialTimeZone` (PO:~64).
- The age rule mixes NY campus date (matching) with UTC date (birthdate guard, `20261113000000:9`).

**Messaging / social:**
- `connections` and `social_connection` (shared by Friends, Dating and direct requests).
- `messaging_sync_connection` opens the direct chat when a connection is accepted.
- The `/api/connections` router reads `get_connection_request_allowance`, `social_connection_list` and `cancel_sent_request`.
- Active Friends groups appear in `src/ui/Messages.tsx` alongside direct conversations, and typing authorization uses `get_active_friends_group` (`20261115040000:13`).
- Realtime channel `messaging:<uid>` notices come from block, connection, group-message and group-member triggers (RT).

**Push:** triggers on `connections` and messages enqueue pushes, suppressed by blocks (`20261104060000`, `20261104060100`).

**Events:**
- The event group queue and its worker produce matching notifications.
- `event_group_private.profile_valid` uses `friends_private.search_area_ready` (PO:305).
- Legacy event-interest RPCs.
- Event picks (`/api/event-picks`) require `contact_allowed` and read the location refs for proximity (`20261128000000`).

**Garden rewards:** require `contact_allowed` (`20261105010000:22,35`).

### 5.2 Rewrite-critical behaviours that are easy to miss

1. **Error-body formats and `code` values differ per router.** The frontend strictly parses dating-live and search-location errors.
2. **LC409 maps differently by route:** 400 on preference saves, 409 on location routes, 503 on `/dating/*`.
3. **`GET /active-friends/status` mutates state.** Reads also expire proposals.
4. **Idempotency keys:**
   - Active commands are keyed by `(actor, requestId)` for 30 days, and a replay returns the *current* status.
   - Reports use `(actor, requestId)` forever: the same content returns the same receipt; different content → 409.
   - Location requests use `(actor, requestId)`, fingerprinted with sha256 over the canonical jsonb text.
   - Group messages use `(sender, clientRequestId)`.
5. **Serialization model:**
   - Advisory locks keyed by `hashtextextended(text, 0)` per pair, per actor and per owner.
   - `FOR SHARE` lock suites over profile, settings, refs, assertions, places and preferences, in a fixed order.
   - `SKIP LOCKED` leasing with 30 s leases.
   - Every RPC requires READ COMMITTED (`25001`).

   The rewrite needs equivalent serialization in TypeScript transactions.
6. **Timestamp string formats are observable:**
   - Report `receivedAt` and receipt `expiresAt`: `YYYY-MM-DDTHH:MI:SS.US` + `Z`.
   - `blockedAt`: Postgres jsonb timestamptz rendering.
   - Interval starts carry microseconds.
   - Report readback compares `receivedAt` strings exactly.

### 5.3 Open questions and oddities (collected)

**Mine (API layer):**
1. **No matcher is scheduled in production.** Active Friends only matches when a client calls `join`, `ready` or `check`, and the DB policy is `enabled=false` by default (§0.2, §3.1).
2. **The Google limiter is per process** (daily cap and per-user 60/min). It is not a real quota with multiple API instances.
3. **Unused endpoints** (queue Q1–Q4, event compatibility E4–E7, F3, F8/F9, D5, D7/D8, L6–L8): keep for API compatibility or drop deliberately. Tests reference them.
4. **Request limit under the legacy production body.** `POST /dating/requests` and `/friends/requests` map 42501 → 403, so if the legacy body is live, hitting the limit shows "connection unavailable" rather than the 429 daily-limit message.
5. **`/dating/candidate` without scoring falls back to `find_dating_candidate`.** That path does not exclude existing connections [Dating §7.4].
6. **Two distance and age formulas coexist:** TS haversine ×1.006, SQL haversine with an epsilon (legacy queue), PostGIS spheroid; NY vs UTC dates. Pick one canonical implementation and document the tolerance.

**From the SQL analyses:**

[Safety §7]

1. **Production's effective `connections_before_insert`** depends on whether the product bundle was applied after `20261013130000` (the rehearsal assumes it was). If so, production counts live connection rows, raises 42501, and the allowance RPC shows stale data. This needs checking on the live database.
2. **On the native chain the CON04 check has no per-initiator lock**, so concurrent requests can exceed 10.
3. **After block then unblock, the UI is inconsistent:** `state` says `none` but `request` returns 42501 until someone deletes the row. Nothing in the UI exposes "remove" for a `none` state.
4. **`remove` and `cancel_sent_request` skip block, discovery and revoked checks.** A blocked user can still delete the shared connection row, which closes the chat for both.
5. **Reports disappear when the reporter's account is deleted** (CASCADE), which is questionable for moderation.
6. **`dating_discovery_enabled` defaults to true and ignores the global `discoverable` master.** `discoverable()` stays safe only because it also requires `discovery_allowed`.
7. **`legacy_discoverable` ignores bans and deletions,** so a banned user who meets the old profile rules still counts as discoverable for connections.
8. **`blockedAt` and `receivedAt` use different timestamp formats.**
9. **`blocks.created_at` is nullable;** the RPC returns null for null or infinite values.
10. **Inside active-friends groups,** blocked members still share the group. They only hide each other's messages; nobody is removed.
11. **Hiding the blocked user's messages differs by schema:** native hides the other user's history; legacy production does not.
12. **The docs are stale:** `docs/settings-safety-backend.md:164-193` still says block and report mutations are "NOT IMPLEMENTED".

[Locations §7]

- **Not constant-time:** the HMAC comparison is a plain `<>`.
- **Unescaped wildcards:** the ILIKE place search does not escape `%` or `_`.
- **Device coordinates kept forever:** exact device GPS coordinates (1-hour TTL) and catalogue refs are never deleted. Only map selections are purged.
- **Dangling refs after purge:** preferences keep pointing at a deleted ref. Any later save that reuses that ref fails with 22023, and `start_friends_discovery` fails with FR409. A save of unchanged preferences with the dead ref also fails, so the client must clear or replace it.
- **Opt-in checks are inconsistent:** device-assisted map confirm checks only `settings.location`, not the masters shape (unlike the device RPC). Map `selected-area` usability never rechecks opt-in; device-reported does.
- **Different order of checks:** device LC403 runs before replay, so a retry after opting out gets LC403 rather than the replayed receipt. In map confirm, LC403 runs after replay.
- **Two error codes for one failure:** the save function raises 22023 for a bad or missing ref, while the trigger raises LC409 for an expired or revoked ref.
- **Shared quota:** the quota is shared across friends and dating and across all methods (10 per hour, 50 per day). Purging map requests frees quota retroactively.
- **Asymmetric expiry:** map `expires_at` is anchored to the claim's `issuedAt + 29 days`, not to the insert time. Catalogue expiry is `min(verified_until, now+30d)`; device expiry is now+1 hour.
- **`actorId` compare is case-sensitive text:** fine for TS-generated tickets.
- **`usable` flag is dead:** it is never set false anywhere, so it is effectively always true.
- **Unchecked `issuedAt`:** `issuedAt` is cast to timestamptz without format checks; any Postgres-parseable string passes.
- **Two copies of the lock list:** the lock ordering in `get_queue_match` (PP:1817-1822) and the friends discovery actions (`20261028000200:62-69`) duplicates the location tables. A rewrite needs equivalent serialization.
- **`setup_started` backfill:** all rows that existed at PO time were marked started.

[Dating §7]

1. The aggregate RPCs use `auth.uid()` instead of `safety_private.actor()`, so anonymous users can read and save. The runtime and request RPCs reject them.
2. Every save or enable bumps **both** revisions; there is no no-op detection.
3. Calling `set_dating_enabled(false)` when already false with an expired location raises **LC409**. Saving preferences with an expired ref raises 22023, so the user must null the ref first.
4. The pool and projection exclude **any** connection row, so an incoming like is invisible in discovery. `rules_pair`, `request` and legacy `find` ignore connections, which is why `find` can return people you are already connected to or have pending requests with.
5. The pool pre-filters by the viewer's radius, then the minimum of both radii. The cap of 100 is by geodesic distance.
6. Distance uses the PostGIS spheroid (`geography`), which the rewrite must replicate or accept drift. `ceil` means a candidate at the same point shows `areaDistanceMiles` 0.
7. Dating adulthood uses the America/New_York date; the profile birthdate guard (`20261113000000:9`) uses the UTC date.
8. Timezone validity depends on Postgres `pg_timezone_names`, which accepts aliases like `US/Eastern` and `posix/...`.
9. `Lesbian` with gender `Man` gives `["Man"]`.
10. Pool exclusions are not deduplicated, while `find_dating_candidate` requires distinct ids.
11. Dating connection requests push a `connection_request` notification. The legacy comment says Dating likes are not announced; that only applied to the dead `dating_matches` table.
12. `city` (`location_city`) and `intent`/`style` are always exposed, and `heightInches` is null when hidden.
13. Docs (`docs/dating-matchmaking.md`) still describe `clarifiedTargets` as required (the DR behavior); AT reverted that.

[Friends/Active §9]

1. `policy.enabled` defaults to false and no migration enables it, while the API reports `enabled: !!worker && db.enabled`. The production state needs confirming.
2. `get_active_friends_status` is a write path: it can expire or cancel proposals.
3. On `AF409` (a race), `finish` rolls back but the anchor keeps its lease token. `reconcile` then returns `uncertain` and the worker exits non-zero; the lease clears after 30 s.
4. The claim pool's geographic prefilter is one-directional (anchor member's radius only), matches **any** historical ref row of a user, and requires only one allowed pair with the anchor. Non-anchor units ignore `not_before`.
5. The pool's `areas` are filtered only by the anchor members' radii; `valid_roster` later requires every member's radius.
6. `finish` requires at least 2 **units**, so a single unit can never form a group on its own.
7. Preferred-size grace applies only to the anchor's `queued_at` and `preferred_size`.
8. During release, other units are requeued with `last_outcome='declined'` or `'expired'` even though they did nothing.
9. Replaying a `requestId` returns the current status rather than the original result. While paused, a replay of join or accept raises `AF503`.
10. `project_friends_candidates` returns candidates in UUID order and silently drops filtered ones. Both the pool and the projection exclude **pending** connections in either direction, while Active Friends does not exclude connections at all.
11. Mutual Friends requests raise `FR409` instead of auto-accepting, unlike `social_connection`.
12. Status reason `discovery_off` also covers a missing `account_settings` row or the global discoverable master being off. The `profile` reason has two meanings.
13. Distance math differs by path:
    - PostGIS spheroid: Friends and Active.
    - Haversine with an epsilon: the legacy queue.
    - TS spherical × 1.006: the Active shortlist.
    - `areaDistanceMiles` is ceil'd while `distanceMiles` is raw.
14. Age uses NY-local `extract(year from age())` with 18–99 in most places, but `dating_adult_on` (≥18, no upper bound) in `discovery_allowed`.
15. The legacy `queue_entries` check still allows `'dating'`. Such rows return `AQ503` and `get_queue_status` reports them.
16. Matching notifications exist only for event-group proposals, and the 200 cap is applied before the unread count.
17. `proposal_members.user_id` has no FK by design, so deleted accounts stay in the roster as opaque IDs. Deleting a user cascades `group_members`, which fires `roster_changed` and cancels growth. Groups and messages are never deleted, even with zero members.
18. Docs are stale on some points: `docs/active-friends-matchmaking.md` describes eligibility that is "independent of discovery switches", which is true, but it predates the photo, interest, timezone and continuous-run requirements added in PO. `docs/active-nearby-backend.md` calls the legacy queue migration "not applied", but it is now in PP.

### 5.4 Tests to port as contract tests

- **API unit tests** (`tests/unit/`):
  - `matchmaking-*.test.ts`, `matching-client.test.ts`;
  - `friends-*.test.ts`, `dating-*.test.ts`, `active-friends-*.test.ts`;
  - `safety-*.test.ts`, `search-locations-api.test.ts`, `google-*.test.ts`;
  - `discovery-*.test.ts`, `default-matching-services.test.ts`, `matchmaking-body-errors.test.ts`.
- **SQL behaviour** (`tests/integration/sql/`):
  - `active-nearby`, `adult-release`, `cancel-sent-request`, `canonical-request-allowance`;
  - `dating-aggregate`, `dating-live`, `dating-rules`;
  - `discovery-privacy`, `discovery-profile-details`;
  - `friends-discovery`, `friends-search-preferences`, `google-search-locations`;
  - `progressive-onboarding`, `event-group-queue`;
  - `safety-contact-guards`, `safety-owner-contact`, `safety-owner-race-session`.
- **Race and offline suites** (`tests/integration/offline/`):
  - `active_friends_acceptance.py`, `active_friends_races.py`;
  - `active-nearby-api.ts`, `active-nearby-races.py`;
  - `dating-live-api.ts`, `dating-live-races.py`;
  - `search-location-races.py`, `search-locations-api.ts`, `social-api.ts`.
- **Production upgrade rehearsal:** `tests/integration/local/rehearse-production-upgrade.mjs`.
- **Benchmarks:** `scripts/benchmark-{active-friends,dating-scoring,friends-scoring}.ts`.

[Locations, tests]

Tests to port:
- `tests/integration/sql/google-search-locations.sql` (LC503, forged and changed signatures, other owner, expired → LC409, LC403, cross-mode PT404, purge at lines 91-97)
- `tests/integration/sql/search-locations.sql`
- `tests/integration/sql/friends-search-preferences.sql`
- `tests/integration/sql/progressive-onboarding.sql`
- `tests/integration/offline/search-location-races.py`
