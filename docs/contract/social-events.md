# Behavioral contract: social, events, event picks, event groups, dining, ingestion

Status: reverse-engineered from branch `rebuild` (code wins over docs). Target: rewrite as TypeScript + plain Postgres, **no Supabase**. The React frontend must keep working unchanged against the HTTP API described here.

Conventions:
- `file:line` cites the current source of truth. Migrations apply in filename order; "final" means the last definition in that order.
- "Actor" = the authenticated user id (today the `sub` of a verified Supabase access token, resolved inside SQL as `auth.uid()`).
- Every JSON error body is `{ "error": string }` unless stated. Exact error strings are part of the contract: the frontend shows `error` to users (`src/auth/authorizedRequest.ts:31-33`, `src/features/events/client.ts:51`).
- "Native UUID messaging" is the schema created by `supabase/migrations/20261013125000_messaging.sql`, and it is the final schema in the migration chain. There is also a bigint "legacy" variant in `supabase/schema-sources/social-contact-migration.sql` / `scripts/product-schema.mjs:37` that is **not** in the migration chain. See Open questions.

---

## 0. Global HTTP behavior (applies to every route below)

| Concern | Behavior | Source |
|---|---|---|
| Cache | Every `/api/*` response sets `Cache-Control: private, no-store`. The social, event-picks and matchmaking routers override this with `no-store`. | `api/index.ts:27-30`, `api/social.ts:41`, `api/event-picks.ts:35` |
| CORS | Allowed origins: no `Origin` header, `https://localhost`, `capacitor://localhost`, and `CORS_ORIGINS` (comma list). Allowed headers: `Authorization`, `Content-Type`, and the account onboarding header. `maxAge` is 600. | `api/index.ts:32-37` |
| Body | `express.json()` with the default 100 kB limit. Express 5 (`package.json:42`): async handler throws reach the router error handler. | `api/index.ts:39` |
| Bad JSON on `/api/connections` and `/api/conversations` | Returns 400 `{"code":"invalid","error":"Invalid matching request body."}` for parse, too-large, encoding, charset or size errors. | `api/matching-body-errors.ts:5-12`, `api/index.ts:88-89` |
| Bad JSON on other routes in this domain | Express's default HTML 400. No JSON. | — |
| Unknown sub-route | Express's default HTML 404 ("Cannot GET …"). Tests rely on 404 for the retired `/api/events/:id/company` (`tests/unit/events-api.test.ts:80-84`). | — |
| `trust proxy` | 1 hop. Rate limiters key on the client IP. | `api/index.ts:25` |
| Bearer parsing | `Authorization: Bearer <token>` is matched case-insensitively with `/^Bearer (\S+)$/i`. A missing token or one longer than 8192 characters gives 401. | `api/social.ts:44-45` |
| Token verification | `verify(token)` calls the auth server's `getUser`. An auth error with status ≥ 500 (or no status) **throws**, which surfaces as 503. Any other auth error, an anonymous user (`is_anonymous=true`) or a non-UUID id returns null, which gives 401. | `api/matchmaking.ts:140-144` |
| Rate-limit 429 body | express-rate-limit v8 with `standardHeaders` (draft-6 `RateLimit-*` headers) and no legacy headers. The body is the configured `message`. The typing limiter has no `message`, so its body is the library default text: "Too many requests, please try again later." | `api/index.ts:41-57,91`, `api/social.ts:75-78` |

**Auth model to replicate.** The frontend gets access tokens from the Supabase JS client (`src/auth/authorizedRequest.ts:17`, `src/features/events/client.ts:40`) and sends them as Bearer tokens. A non-Supabase backend must verify these same JWTs, or the frontend's auth layer must change. That is out of scope for this domain but blocking. The realtime channel `messaging:<uid>` is also subscribed through the Supabase client (`src/features/messaging/useMessagingRealtime.ts:62`).

---

## 1. Endpoints

### 1.1 Endpoint table

| # | Method + path | Auth | Rate limit | Backing logic (today) | Frontend caller |
|---|---|---|---|---|---|
| C1 | `GET /api/connections/request-allowance` | Bearer | — | `get_connection_request_allowance()` | `src/ui/useRequestAllowance.ts:14` |
| C2 | `GET /api/connections` | Bearer | — | `social_connection_list()` | `src/ui/Requests.tsx:19,41`, `src/ui/Activity.tsx:31,47` |
| C3 | `GET /api/connections/:targetId` | Bearer | — | `social_connection(target,'get')` | `src/ui/Discover.tsx:42` |
| C4 | `POST /api/connections/:targetId` | Bearer | — | `social_connection(target,'request')` | none directly (`connections.request` in `src/features/connections/client.ts:11` is unused). Requests are made through matchmaking routes that call `social_connection` internally (§2.1.8). |
| C5 | `POST /api/connections/:targetId/accept` | Bearer | — | `social_connection(target,'accept')` | `src/ui/request-actions.ts:9` |
| C6 | `DELETE /api/connections/:targetId` | Bearer | — | `social_connection(target,'remove')` | `src/ui/request-actions.ts:6`, `src/ui/Messages.tsx:393` |
| C7 | `POST /api/connections/:targetId/cancel` | Bearer | — | `cancel_sent_request(target, requestedAt)` | `src/ui/SentRequests.tsx:21` |
| M1 | `GET /api/conversations/activity` | Bearer | — | `social_activity()` | `src/data/navigation.ts:16`, `src/mobile/App.tsx:93`, `src/ui/Messages.tsx:78` |
| M2 | `GET /api/conversations?page=N` | Bearer | — | `social_inbox(page)` | `src/ui/Messages.tsx:72`, `src/data/navigation.ts:14` |
| M3 | `GET /api/conversations/:id/messages[?before=N or ?after=N]` | Bearer | — | `social_history(id,before,after)` | `src/ui/Messages.tsx:214,224` |
| M4 | `POST /api/conversations/:id/messages` | Bearer | 30 msgs/min/sender (in SQL) | `social_send(id,body,requestId)` | `src/ui/Messages.tsx:313`, `src/ui/useEventPicks.ts:71` |
| M5 | `POST /api/conversations/:id/read` | Bearer | — | `social_read(id,seq)` | `src/ui/Messages.tsx:290` |
| M6 | `POST /api/conversations/:id/typing` | Bearer | 120/min per user id | `messaging_typing(id,isGroup,typing)` | `src/features/messaging/useConversationTyping.ts:14` |
| M7 | `POST /api/conversations` | Bearer | — | always 503 | `src/features/messaging/client.ts:10-11` (`ensureEventConversation`, never called) |
| M8 | `POST /api/conversations/:id/leave` | Bearer | — | always 503 | none |
| E1 | `GET /api/events` | **none** (token ignored) | 100 / 15 min / IP | `public_live_events` + `event_categories` | `src/ui/Events.tsx:36`, `src/data/navigation.ts:12` |
| E2 | `GET /api/events/:id` | **none** | 600 / 15 min / IP | `public_live_events(p_id)` | `src/ui/Events.tsx:214`, `src/ui/useEventPicks.ts:31` |
| P1 | `GET /api/event-picks/:conversationId` | Bearer | 120 / 15 min / IP | `get_conversation_event_pool` (service) + TS ranking | `src/features/events/picks.ts:8` (via `src/ui/useEventPicks.ts:19`) |
| D1 | `GET /api/dining?date=YYYY-MM-DD` | Bearer | 120 / min / IP | `select … from dining_menus` | **none in `src/`** (only `src/types/database.ts`) |
| G1–G3 | `GET/POST/DELETE /api/matchmaking/events/:listingId/group-queue` | Bearer | — | `get/join/leave_event_group_queue` | `src/features/matchmaking/client.ts:58-60` |
| L1–L4 | `GET /api/matchmaking/events/:listingId/status`, `POST/DELETE …/interest`, `GET …/matches` | Bearer | — | listing matchmaking RPCs | see §1.6 |
| N1–N2 | `GET /api/matchmaking/notifications`, `POST /api/matchmaking/notifications/:id/read` | Bearer | — | `get_matching_notifications`, `mark_matching_notification_read` | see §1.6 |

The connection routes are registered in this order: `/request-allowance`, `/`, `/:targetId/cancel`, `/:targetId` (GET, POST), `/:targetId/accept`, `/:targetId` (DELETE) (`api/social.ts:56-73`). The conversation routes are registered as `/:id/typing`, `/activity`, `/`, `/:id/messages` (GET, POST), `/:id/read`, then the two 503 routes (`api/social.ts:75-108`). `request-allowance` and `activity` must be matched before the `:id` routes.

### 1.2 Shared behavior of `/api/connections` and `/api/conversations` (`api/social.ts`)

Pre-checks run in this order:
1. Transport not configured: 503 `This service is not configured.`
2. Bad or missing bearer token, or verify returns null: 401 `Sign in to continue.`
3. The individual RPC is not available: 503 `This service is not available yet.` (`api/social.ts:17`)

Input helpers:
- `body(request)`: the body must be absent or exactly `{}` (strict). Otherwise 400 `Unexpected request fields.`
- `noQuery`: the query must be empty. Otherwise 400 `Invalid request parameters.`
- `id(param)`: must be a UUID (zod `z.uuid()`, RFC variant). Otherwise 400 `Invalid account or conversation.`

SQLSTATE-to-HTTP mapping (`api/social.ts:16-31`). It applies to every social RPC:

| SQLSTATE / code | HTTP | `error` |
|---|---|---|
| `28000`, `PGRST301/302/303` | 401 | `Sign in again to continue.` |
| `42501`, `MSG01`, `MSG03`, `MSG04`, `MSG05`, `MSG07`, `CON02`, `CON03`, `CON05` | 403 | `This conversation or connection is unavailable.` |
| `SC409`, `MSG10` | 409 | `That message request was used for different content. Reload before retrying.` |
| `MSG11`, `CON04` | 429 | `Too many requests. Try again later.` |
| `22023`, `23514`, `22021`, `22P05`, `MSG08`, `MSG09`, `CON01` | 400 | `Check the request fields.` |
| anything else (deadlock `40P01`, `PGRST202`, …) | 503 | `The operation could not be confirmed. Reload before retrying; changes may already be saved.` |
| RPC success but the response fails its zod schema | 502 | `The response could not be confirmed. Reload before retrying; changes may already be saved.` |
| uncaught non-SocialFailure (for example verify throwing) | 503 | same as the 503 row above |

Tested in `tests/unit/social-api.test.ts:49-61`. The rewrite should keep the **HTTP status and message pairs**. It does not need to keep the SQLSTATEs.

### 1.3 Connections

**C1 `GET /api/connections/request-allowance`**
- Request: no body and no query (400 otherwise).
- Success 200 (`ConnectionRequestAllowanceSchema`, `shared/connections.ts:3-10`): `{ limit: 10, used: int≥0, remaining: 0..10, availableAt: ISO-8601 with offset | null }`.
  - `used` = number of rows in `connection_request_log` for the actor with `created_at > now()-24h`. It **can exceed 10**.
  - `remaining = max(0, 10-used)`.
  - `availableAt` = `created_at + 24h` of the 10th-most-recent log row in that window when `used ≥ 10`, otherwise null (`supabase/migrations/20261030000100_connection_request_allowance.sql:5-18`).
  - The schema refine requires `remaining=max(0,limit-used)` and `availableAt` non-null if and only if `remaining=0`. If the server output is inconsistent, the response is 502 (`tests/unit/social-api.test.ts:29-30`).
- Errors: standard.

**C2 `GET /api/connections`**
- Request: no body and no query.
- 200 `ConnectionListSchema` (`shared/connections.ts:17-23`):
  ```
  { incoming: [{id, display_name, avatar_url|null, mode: 'friends'|'dating'|null, requested_at}],
    sent:     [same],
    connected:[{id, display_name, avatar_url|null, mode|null, conversationId: uuid|null}] }
  ```
- Rules (final `social_connection_list`, `supabase/migrations/20261029000100_relationship_modes.sql:69-81`):
  - It includes connection rows where the actor is a participant, the pair is not blocked in either direction, the connection id is not in `safety_private.revoked_connections`, **and** either the status is accepted or **both** actor and peer are currently `discoverable` (§2.1.2). Pending requests disappear while either side is not discoverable.
  - Ordering within each list: `created_at desc, id asc`. `requested_at` = `connections.created_at` serialized by Postgres jsonb. Today this is `"2026-11-19T00:00:00.123456+00:00"`, with **microsecond precision**, and C7 depends on it.
  - `display_name`/`avatar_url` come from the person projection (§2.1.5). The projection has no `last_read_seq`.
  - `mode` = `social_private.relationship_modes.mode` for the connection id, or null.
  - `conversationId` (connected list) = id of the conversation whose `source_key = 'direct:<user_a>:<user_b>'`.

**C3 `GET /api/connections/:targetId`**
- 200 `ConnectionStateSchema` (`shared/connections.ts:12-16`): `{ status: 'none'|'sent'|'incoming'|'connected', conversationId: uuid|null }`.
- `none` is returned when there is no row, the pair is blocked, or the connection is revoked. `sent` means pending and initiated by the actor. `incoming` means pending and initiated by the peer. `connected` means accepted, and `conversationId` is non-null only in this case (`supabase/migrations/20261027000000_product_prerequisites.sql:776-782`).
- target = actor gives 22023, which maps to 400. No discoverability check applies to `get`.

**C4 `POST /api/connections/:targetId`** (request)
- Body `{}` or none. Success returns 200 state.
- Rules: see §2.1.1. Creating a pending row consumes allowance. When the peer has already sent a request, the call **accepts** instead. It is a no-op returning the current state when the actor already sent a request or the pair is already connected.
- Errors: 403 for blocked, not discoverable (either side) or revoked pair. 429 `CON04` when allowance is exhausted. 400 for self.

**C5 `POST /api/connections/:targetId/accept`**
- Accepts only when the request is pending and incoming. Returns the state when already connected. Otherwise 403 (`No incoming request`, 42501). Same discoverability, block and revocation checks as C4.

**C6 `DELETE /api/connections/:targetId`**
- Deletes the pair's connection row **in any state** (decline, unsend or disconnect) **without** discoverability checks. It is allowed even when the pair is blocked or revoked. Returns 200 state, normally `{status:'none',conversationId:null}`.
- Side effects: when the row was accepted, both participants' memberships of the direct conversation get `left_at=now()`. The conversation then disappears from the inbox and history returns 403. A realtime "changed" event goes to both users. The allowance is **not** refunded.

**C7 `POST /api/connections/:targetId/cancel`**
- Body (strict): `{ requestedAt: ISO datetime with offset }`. Otherwise 400 `Invalid sent request.` No query is allowed.
- It deletes the row only when it is pending, `initiated_by = actor`, and `created_at = requestedAt` **exactly** (`supabase/migrations/20261124000000_cancel_sent_request.sql:2-15`).
- 200 body is the JSON literal `true`. When nothing matched it returns **409** `This request is no longer pending. Refresh your requests.` (`api/social.ts:62-71`). The frontend validates with `z.literal(true)` (`src/features/connections/client.ts:13`).
- Rewrite note: `requested_at` from C2 must round-trip exactly. Keep microsecond timestamps as strings, or compare at the precision you emit.

### 1.4 Conversations

**M1 `GET /api/conversations/activity`**
- 200 `MessagingActivitySchema`: `{ unreadConversations: int, incomingRequests: int }`.
- `unreadConversations` = count of the actor's active memberships (`left_at is null`) that have ≥1 message with `seq > max(joined_after_seq,last_read_seq)` and `sender_id IS DISTINCT FROM actor`, not hidden by a block (`supabase/migrations/20261013130000_connection_requests.sql:142-150`). Messages with a null sender (deleted account) **count**.
- `incomingRequests` = length of C2 `incoming` (`supabase/migrations/20261027000000_product_prerequisites.sql:867-871`).

**M2 `GET /api/conversations?page=N`**
- Query is strict: only `page`, coerced int 1..10000, default 1. Anything else gives 400 `Invalid request parameters.` No body is allowed.
- 200 `ConversationsSchema` (`shared/messaging.ts:14-19`):
  ```
  { conversations: [{ id, kind: 'direct'|'event_group', created_at, mode: 'friends'|'dating'|null,
                      participants: Participant[], latest_message: Message|null, unread_count: int }],
    hasMore: boolean }
  ```
- Rules (`messaging_list_conversations`, `supabase/migrations/20261013125000_messaging.sql:190-220`, wrapped by the final `social_inbox` in `supabase/migrations/20261029000150_uuid_relationship_projection.sql:119-133`):
  - It includes the actor's memberships with `left_at is null`, both direct and event_group.
  - Page size is **50**. Ordered by `activity desc, conversation id desc`. `activity` = `created_at` of the latest visible message, otherwise the membership `joined_at`. `hasMore` = a 51st row exists.
  - `latest_message` = the highest-seq message with `seq > joined_after_seq` that is not hidden (§2.2.4), or null.
  - `unread_count` = count of messages with `seq > max(joined_after_seq,last_read_seq)`, sender ≠ actor (null counts), and not hidden. **Capped at 99.**
  - `participants` is replaced by the person projection (§2.1.5) for every active member, **including the actor**, ordered by `joined_at, user_id`. A member's `last_read_seq` is the real value only for the actor and for peers who pass `contact_allowed`. Otherwise it is 0.
  - `mode` = `relationship_modes.mode` for the pair (actor, direct peer). It is null for event_group conversations.
- Messages: `Message = {id, conversation_id, seq, sender_id|null, body, created_at}`. `client_request_id` is stripped.

**M3 `GET /api/conversations/:id/messages`**
- Query is strict: `before` and `after` are optional, coerced ints 0..2^53-1, and **not both** (400 `Invalid request parameters.`). In SQL, `before < 1` raises 22023, which maps to 400. No body is allowed.
- 200 `HistorySchema` (`shared/messaging.ts:20-23`): `{ kind, canSend, messages: Message[], participants: Participant[], nextCursor: int|null }`.
- Rules (`messaging_history`, `supabase/migrations/20261013125000_messaging.sql:224-258`, plus `social_history`, `supabase/migrations/20261027000000_product_prerequisites.sql:828-835`):
  - The actor must have an active membership. A missing conversation gives `MSG01` (403). Not a member, or the member has left, gives `MSG03` (403).
  - Without `after`: the newest 50 visible messages with `seq > joined_after_seq` (and `< before` when given), returned in **ascending** seq order. `nextCursor` = seq of the oldest returned message when more older messages exist, otherwise null.
  - With `after`: up to 50 visible messages with `seq > max(joined_after_seq, after)`, ascending. `nextCursor` is always null. The frontend does not use `after`.
  - `canSend` = the conversation is **direct**, the actor has a direct peer, and `contact_allowed(actor, peer)` holds (§2.1.3). Event-group chats are always `canSend:false` through this API.
  - `participants` uses the same projection as M2.

**M4 `POST /api/conversations/:id/messages`**
- Body (strict `SendMessageSchema`): `{ body: string, clientRequestId: uuid }`. `body` is **trimmed by zod** (JS `String.prototype.trim`), and its length after trimming must be 1..2000 UTF-16 code units. Otherwise 400 `Use a message of 1–2000 characters and a valid request ID.` No query is allowed.
- 200 `Message`.
- Rules (`social_send`, `supabase/migrations/20261027000000_product_prerequisites.sql:836-854`, then `messaging_send`, `supabase/migrations/20261013125000_messaging.sql:260-297`):
  1. Trim POSIX whitespace from both ends. Reject (22023, 400) when the result is empty under Unicode-whitespace trimming (`profile_language_key`), when its UTF-16 length is > 2000, or when the request id is null.
  2. The conversation must be a direct chat in which the actor is an active member with a peer. Otherwise 42501 (403). **Sending to event_group chats is impossible.**
  3. Lock the pair. Require `contact_allowed` (403).
  4. Idempotency, scoped per actor: when `(actor, requestId)` is already recorded in `social_private.send_requests`, the stored message is returned if both body and conversation are equal. Otherwise `SC409` (409). The contact check (step 3) runs **before** the replay, so a retry after a block returns 403.
  5. `messaging_send` re-checks membership and the 1..2000 character length (codepoints) and serializes per sender. Its own replay check on `(conversation, sender, client_request_id)` gives `MSG10` (409) on a body mismatch. `MSG07` (no other active member) and `MSG05` (block) both map to 403. **Rate limit:** ≥ 30 messages from this sender (all conversations) in the last 60 s gives `MSG11` (429).
  6. `conversations.last_seq += 1` (row lock, so seq order equals commit order). Insert the message. Set the sender's `last_read_seq = seq`. Record `send_requests`.
- Side effects: a push outbox row `('message', ref=conversation_id)` for each other active participant who has a push device and no block with the sender. Pending rows are deduped by `(user_id,kind,ref) where sent_at is null`, and failures are swallowed (`supabase/migrations/20261104060000_push_notifications.sql:36-59`). Realtime "changed" goes to active non-blocked members (`supabase/migrations/20261115030000_messaging_realtime.sql:24-52,118`).
- Event-pick shares are ordinary messages whose last line is `/events/<uuid>` (`src/features/events/picks.ts:13-27`). The server does not treat them specially.

**M5 `POST /api/conversations/:id/read`**
- Body (strict) `{ seq: int ≥ 0 }` and `Number.isSafeInteger`. Otherwise 400 `Invalid read position.`
- 200 `{ lastReadSeq: int }`.
- Rules (`social_read`, `supabase/migrations/20261027000000_product_prerequisites.sql:855-866`):
  - The conversation must be a direct chat with a peer (403). `contact_allowed` is required (403).
  - `seq` must be 0 or the seq of an existing, non-hidden message in **this** conversation (otherwise 403).
  - New value = `max(old, min(seq, conversations.last_seq))`, so it is monotonic. The response returns the stored value.
- Side effect: realtime "changed" goes to members when the participant row changes.

**M6 `POST /api/conversations/:id/typing`**
- Body (strict) `{ typing: boolean, isGroup: boolean }`. Otherwise 400 `Invalid typing status.` No query is allowed. The rate limit is 120/min keyed by the verified user id.
- 200 `{ ok: true }`.
- When `isGroup=false`, the actor must get `canSend=true` from M3 logic for `:id`. Otherwise 42501 (403). Recipients = M3 `participants` other than the actor and not blocked.
- When `isGroup=true`, `:id` is an **Active Friends group id**. The actor must be an active member and an adult account, otherwise 42501. Recipients = active group members (cross-domain).
- Side effect only: a broadcast `typing` event `{conversationId, userId, isGroup, typing}` (`TypingEventSchema`, `shared/messaging.ts:30-32`) on each recipient's private topic `messaging:<recipientId>`. Nothing is stored (`supabase/migrations/20261115040000_messaging_typing.sql:4-31`).

**M7 `POST /api/conversations`** → 503 `Event-group conversations are not available yet.` (after auth).
**M8 `POST /api/conversations/:id/leave`** → 503 `Event-group conversation changes are not available yet.`

### 1.5 Events

**E1 `GET /api/events`**
- No authentication. The frontend may send a Bearer token, and it is ignored.
- Query is **not strict** (`EventQuerySchema`, `shared/events.ts:3-9`): `category` (trimmed, 1..80), `page` (1..100, default 1), `limit` (1..50, default 12), and `latitude`/`longitude` (in range and **both or neither**). Unknown keys are ignored. An invalid query gives 400 `Invalid event filters.`
- 200 `EventsResponseSchema`: `{ events: Event[], categories: string[], page, hasMore }`.
  - `Event = {id,title,description|null,category|null,starts_at|null,ends_at|null,location_name|null,address|null,city|null,image_url|null,source,source_url|null,status,distance_miles|null}`. `latitude`/`longitude` are **never** returned (`tests/unit/events-api.test.ts:46-48`).
  - `distance_miles`: haversine with R = 3958.8 mi, rounded to 0.1, and only when the query has coordinates **and** the row has coordinates. Otherwise null (`api/events.ts:9-13,34-36`).
  - `categories`: all distinct, non-blank categories among currently visible events. The category filter does **not** apply. Sorted ascending by DB collation (`supabase/migrations/20261002120000_event_company.sql:101-107`).
  - `hasMore`: fetch `limit+1` rows at `offset=(page-1)*limit` and check whether the extra row came back.
- Visibility (final `public_live_events`, `supabase/migrations/20261116010000_event_directory_order.sql:5-30`): `listing_type='event'`, `status IN ('active','rescheduled')`, and `(starts_at >= now() OR ends_at >= now())` (a row where both are null is excluded). With `category`, the match is exact and case-sensitive.
  - Order: upcoming first (`starts_at < now()` false sorts before true), then `starts_at asc`, then `id asc`. Ongoing multi-day events come after all upcoming ones.
- Errors: 503 `Events service is not configured.` and 503 `Events are temporarily unavailable. Please try again.` (any DB error; logged). 429 `{"error":"Too many requests from this IP, please try again later."}`.

**E2 `GET /api/events/:id`**
- `:id` must be a UUID. Otherwise 400 `Invalid event ID.` The limiter is chosen by the regex `^/[0-9a-f-]{36}/?$` (detail budget: 600 per 15 minutes) (`api/index.ts:58-61`).
- 200 `Event` with `distance_miles:null`. When the event is not visible by E1's rules: 404 `This event is no longer available.`
- The retired `GET|POST /api/events/:id/company` return 404 (Express default) with no database access.

### 1.6 Listing matchmaking, event-group queue, notifications (`/api/matchmaking/...`)

The `/api/matchmaking` router has its own auth and error envelope: `{ code, error }` (`api/matchmaking.ts:249-262,420-424`). Detailed contract: §2.5–2.6 and the subsection below.

**Shared behavior for all `/api/matchmaking/*` routes** (`api/matchmaking.ts:249-262`)
- Every response sets `Cache-Control: no-store`.
- Transport not configured: 503 `{code:'unavailable', error:'Matching service is not configured.'}`.
- Missing token, a token longer than 8192 characters, or `verify` returning null: 401 `{code:'auth', error:'Sign in with a valid session to use matching.'}`.
- Unparseable body: 400 `{code:'invalid', error:'Invalid matching request body.'}`.
- There is no rate limiter on these routes.

**`listingId` guard** (`:357-363`)
- `:listingId` must be a UUID, the request must have no query string, and the body must be absent or exactly `{}`.
- Otherwise 400 `invalid`: `Use a valid listing ID without extra request fields.`

**`requireProfile`** (`:364-368`)
- Calls `get_matchmaking_profile()` (another domain).
- If it returns null: 409 `unavailable`: `Save a matching profile before joining or checking event matching.`
- If the profile is malformed: 502.

| # | Route | Steps | 200 body | Frontend |
|---|---|---|---|---|
| G1 | `GET /api/matchmaking/events/:listingId/group-queue` | guard → `get_event_group_queue` | `EventGroupQueueSchema` (`shared/matchmaking.ts:38-42`): `{state:'idle'\|'waiting'\|'proposal', proposal:{id, eventId, members:[{id,name,avatar\|null}] (2..4, unique)}\|null}`. Refine: `state=='proposal'` if and only if `proposal != null`. The API also requires `proposal.eventId == :listingId` and the actor to be one of the members; otherwise 502 (`:369-375`). | `src/mobile/EventGroup.tsx:23` polls every **3 s** while waiting (`:18-25`) |
| G2 | `POST …/group-queue` | guard → requireProfile → `join_event_group_queue` | same | `src/mobile/EventGroup.tsx:99` |
| G3 | `DELETE …/group-queue` | guard → `leave_event_group_queue` | same, normally `{state:'idle',proposal:null}` | `src/mobile/EventGroup.tsx:100,116` |
| N1 | `GET /api/matchmaking/notifications` | no query and no body, otherwise 400 `Unexpected notification request fields.` → `get_matching_notifications` | `MatchingNotificationsSchema` (`shared/matchmaking.ts:44-47`): `{notifications:[{id,eventId,proposalId,readAt\|null,createdAt,title}] ≤200, unreadCount}`. Refine: `unreadCount` equals the count of `readAt==null`, and ids are unique. | `src/ui/Activity.tsx:32` |
| N2 | `POST /api/matchmaking/notifications/:id/read` | empty request; `:id` must be a UUID, otherwise 400 `Invalid notification ID.` → `mark_matching_notification_read` | the feed | `src/ui/Activity.tsx:167,178` |
| L1 | `GET /api/matchmaking/events/:listingId/status` | guard → `get_listing_matchmaking_status` | `{isInterested, available}` (strict) | no caller (`src/features/matchmaking/client.ts:54-57` is unused) |
| L2 | `POST …/interest` | guard → requireProfile → `express_listing_matchmaking_interest` | status | no caller |
| L3 | `DELETE …/interest` | guard → `withdraw_listing_matchmaking_interest` | status | no caller |
| L4 | `GET …/matches` | guard → requireProfile → status. If `!available` or `!isInterested`: 409 `Opt in to compatibility for an available event before checking matches.` Otherwise → `get_listing_event_matches` | `{candidates:[{id,name,avatar,interests}]}`. SQL order is preserved. If any row fails the `label` or `safeUrl` checks, the **whole** response is 502. | no caller |

**Error mapping** (`unwrap`, `api/matchmaking.ts:229-243`). Response shape is `{code, error}`.

| Codes | HTTP | `code` | `error` |
|---|---|---|---|
| `28000`, `PGRST301`, `PGRST302`, `PGRST303` | 401 | `auth` | `Your session has expired. Sign in again.` |
| `PGRST202`, `42883` | 503 | `unavailable` | `Matching RPC is not available yet.` |
| `23505` | 400 | `invalid` | `That username is taken. Choose another.` |
| `22023`, `23514` | 400 | `invalid` | `Check your profile fields and try again.` |
| `PT404` | 404 | `unavailable` | `This event is no longer available.` |
| `PT409` | 409 | `unavailable` | `Event matching prerequisites are not met. Check your saved profile, event availability and consent for this queue or compatibility action.` |
| `AQ409`, `AQ503`, `PF409` | see source | | not raised by these routes |
| anything else, **including `42501`** | 503 | `provider` | `Matching service failed. Please try again.` |
| schema failure | 502 | `malformed` | `Matching service returned an invalid response.` |

The frontend client (`src/features/matchmaking/client.ts`) aborts after 15 s and maps a timeout to 503 `provider`.

### 1.7 Event picks

**P1 `GET /api/event-picks/:conversationId`** (`api/event-picks.ts:32-53`)

Checks in order:
1. Not configured: 503 `Event ideas are not available yet.`
2. Any query parameter: 400 `Invalid request parameters.`
3. Bad token: 401 `Sign in to continue.`
4. `:conversationId` is not a UUID: 400 `Invalid conversation.`
5. The pool function raises 42501 (not a participant, not a direct chat, or `contact_allowed` false): 403 `This conversation is unavailable.`
6. Any other failure, including the pool response failing `EventPoolSchema` (for example a person with **> 20 interests**) or a 5 s timeout: 503 `Event ideas are temporarily unavailable.`

- 200 `EventPicksResponseSchema`: `{ picks: [{ event: Event(distance_miles:null), reason: {kind:'shared'|'viewer'|'peer'|'both', viewerInterest|null, peerInterest|null} }] (≤3), algorithmVersion: 'event-picks-v1' }`.
- The pool function is service-only and returns private inputs (§2.4). The API strips distances and radii.

### 1.8 Dining

**D1 `GET /api/dining?date=YYYY-MM-DD`** (`api/dining.ts`)
- Rate limit 120/min/IP. 429 `{"error":"Please wait a moment before refreshing menus."}`.
- Not configured: 503 `Food menus are unavailable. Try again in a moment.` A missing or bad token, or verify returning null: 401 `Sign in to browse food menus.` (token regex `^Bearer (\S{1,8192})$`).
- Query is strict `{date}` (`DiningQuerySchema`, `shared/dining.ts:5-6`): ISO date ≥ `0001-01-01`. Otherwise 400 `Choose a valid menu date.`
- 200 `DiningResponseSchema` (`shared/dining.ts:19-33`): `{ date, menus: [{id, source:'nutrislice_sbu'|'sbu_hospital', location_slug, location_name, menu_slug, menu_name, menu_date, source_url, items: DiningItem[], notices: string[], last_synced_at}] }`. Rows are those with `menu_date = date`, ordered by `location_name, menu_name`.
- More than 500 rows, any DB error, or a schema failure gives 503 (`Food menus are unavailable. Try again in a moment.`). The API never returns a truncated day.

---

## 2. Business rules

### 2.1 Connections

**2.1.1 Lifecycle.** There is one row per unordered pair in `connections(user_a<user_b)`: no row means **none**, `pending` carries the initiator, and then `accepted`. There is no `declined` state. Declining, cancelling or disconnecting **deletes** the row (C6, C7).

| Actor action | Current state | Result |
|---|---|---|
| request | none | Insert pending (initiator=actor). Consumes allowance. |
| request | pending, initiated by peer | Becomes accepted ("request accepts"). |
| request | pending by actor, or accepted | No-op. Returns state. |
| accept | pending by peer | Becomes accepted. |
| accept | accepted | No-op. |
| accept | none, or pending by actor | 403 |
| remove | any | Delete row. |
| cancel(requestedAt) | pending by actor with exactly that created_at | Delete row and return `true`. Otherwise 409. |

Preconditions for request and accept (`supabase/migrations/20261027000000_product_prerequisites.sql:783-805`): actor ≠ target; the actor is a verified non-anonymous user; no block in either direction; **both** users are `discoverable` (§2.1.2); the existing row (if any) is not in `revoked_connections`. Concurrency: the pair is serialized (`FOR SHARE` on both profiles, plus an advisory xact lock on hash `'pebble.safety.pair.v1:'||least||':'||greatest`), and the `account_settings` rows are locked `FOR SHARE`.

DB triggers enforce the same rules whatever writes the table. A rewrite should enforce them in a single service layer:
- Insert: initiator must be the actor, status must be pending, and the pair must not be blocked. Normalize `user_a<user_b`. **Allowance:** count `connection_request_log` rows for the initiator in the last 24h. If ≥ 10, raise `CON04`. Otherwise append a log row (`supabase/migrations/20261013130000_connection_requests.sql:24-45`). Cancelling or removing never deletes log rows, so there is **no refund**. The allowance is shared across Friends and Dating.
- Update: only `pending→accepted`, only by the non-initiator, and only when not revoked. The identity columns are immutable (`supabase/migrations/20261027000000_product_prerequisites.sql:565-586`). `responded_at` is set to now.
- Delete: either participant.
- Admission: both users must be discoverable at insert and at accept (`supabase/migrations/20261027000000_product_prerequisites.sql:965-975`).

**2.1.2 `discoverable(person)`** (final: `supabase/migrations/20261116030000_progressive_onboarding.sql:178-188`) = `legacy_discoverable(person)` OR (`discovery_allowed` AND `matching_profile_ready` AND ((`friends_discovery_enabled` AND `friends_search_preferences.setup_started`) OR (`dating_discovery_enabled` AND `dating_owner_aggregates.profile.enabled = true`))).
- `discovery_allowed` (`:135-145`): the profile is active; the auth user is non-anonymous, not deleted and not banned; the master `discoverable` setting is true; the person is an adult (18+) on the America/New_York campus date; username is 1..80 characters and display_name 1..120, both non-blank; bio ≤ 1000.
- `matching_profile_ready` (`:129-133`): at least one valid interest (1..120 characters, non-blank) **and** a stored profile photo (`photo_private.photos.jpeg` not null).
- `friends_discovery_enabled`: `discovery_allowed` AND `detailed_settings.friendsDiscovery` (default **true**). `dating_discovery_enabled`: `detailed_settings.datingDiscovery` (default true when no row exists, but the default settings document stores `false`; see `supabase/migrations/20261029000200_friends_discovery_default.sql:16`).
- `legacy_discoverable` (`:158-174`): the full legacy onboarding check. Active, non-anonymous, master discoverable, 18+, valid name/bio/city, 3..30 valid interests, 1..56 non-overlapping valid availability windows, 1..20 valid intents, `distance ∈ {Nearby, 5 miles, 10 miles}`, and `group ∈ {One-on-one, Small groups, Either}`.

**2.1.3 `contact_allowed(a,b)`** (who may message or read whom): no block in either direction, AND both are non-anonymous auth users, AND an **accepted** connection exists that is not revoked, AND both profiles are `is_active` (`supabase/migrations/20261027000000_product_prerequisites.sql:2133-2137`, `:748-750`). History reads (M3) require only membership. Send, read receipts, typing and event picks require `contact_allowed`.

**2.1.4 Blocks** (written by the safety domain). A block insert permanently adds **every** connection id of the pair to `safety_private.revoked_connections` (`supabase/migrations/20261027000000_product_prerequisites.sql:544-560`). Consequences:
- State reads `none`, the pair is missing from C2, and send, read and typing return 403. `canSend` is false. The peer's display name becomes `Account <uuid>`, the avatar becomes null, and the peer's `last_read_seq` reads as 0. Messages from the blocked party are hidden in the history, inbox, unread counts and activity (`messaging_hidden`).
- Unblock does **not** restore the connection. A new request on the old row fails with 403 until the row is deleted (C6). After that a fresh request and acceptance work.
- The direct conversation membership is **not** ended by a block, so the chat stays in the inbox.

**2.1.5 Person projection** (`social_private.person`, final `supabase/migrations/20261027000000_product_prerequisites.sql:946-950`). It returns `{id, display_name, avatar_url, last_read_seq}`. When `profile_audience(viewer, person)` holds, `display_name` = `profiles.display_name` (or `Account <uuid>` if there is no profile) and `avatar_url` = the profile avatar only if it starts with `https://`. Otherwise `display_name='Account <uuid>'` and `avatar_url=null`. `profile_audience` = self, OR contact_allowed, OR (not blocked AND both discoverable AND a non-revoked pending connection exists) (`:940-945`).

**2.1.6 Relationship mode.** `social_private.relationship_modes(user_a,user_b,connection_id,mode)` records whether a relationship began in Friends or Dating. It is written only by the matchmaking flows, not by `/api/connections` (`supabase/migrations/20261029000100_relationship_modes.sql:15-67`).
- The Friends request/accept (`friends_discovery_connection`) refuses dating-origin pairs (`FR409`). It records `friends` only for new relationships or ones already marked friends.
- The Dating request (`request_dating_connection`) refuses pairs with a friends origin or an unrecorded existing relationship (`DL409`) and records `dating`.
- A mode cannot change while it is attached to the same connection id (42501).

**2.1.7 Push and realtime side effects of connection writes:**
- Insert: push `connection_request` to the recipient (no ref; deduped while unsent). Skipped when the recipient has no device or there is a block.
- pending→accepted: push `connection_accepted` to the initiator. The direct conversation is opened (§2.2.1).
- Any insert, update or delete: realtime `changed` to both users.

**2.1.8 Request entry points used by the frontend.** These are other domains that call `social_connection` internally: `friends_discovery_connection(target, 'request'|'accept')` under `/api/matchmaking/friends/...` and `request_dating_connection(target)` under `/api/matchmaking/dating/...`. They share the allowance and every rule above.

### 2.2 Messaging

**2.2.1 Conversation creation and membership.**
- Direct: exactly one per pair, `source_key='direct:<lower uuid>:<higher uuid>'`. Accepting a connection upserts the conversation and (re)joins both users **keeping history**: `joined_at`, `joined_after_seq` and `last_read_seq` are preserved and `left_at` is set to null. Ending an accepted connection sets `left_at=now()` for both (`supabase/migrations/20261013125000_messaging.sql:81-112,329-342`).
- event_group: `source_key='event_group:<group id>'`. When created, it joins all current `event_group_members`. A later join starts after the current `last_seq` (`joined_after_seq=last_seq`, no history). Deleting an `event_group_members` row sets `left_at`, unless the listing itself was deleted (`:160-188,346-361`). **No API path creates these chats today** (M7 returns 503). See the event-group section for whether the worker creates them.
- `messages.sender_id` becomes null when the sender's account is deleted, and the body is kept (FK `(conversation_id,sender_id)` → participants `ON DELETE SET NULL (sender_id)`).

**2.2.2 Ordering and limits.**
- `seq` is per conversation, gap-free, and assigned under a row lock on `conversations`.
- Body: trimmed, 1..2000 characters, and at least one non-whitespace character (DB CHECK on codepoints; the API counts UTF-16 units).
- Rate limit: 30 sends/minute/sender across all conversations.
- Idempotency: per (actor, clientRequestId). Same body and conversation returns the original message; otherwise 409.

**2.2.3 Read receipts and unread counts.**
- `last_read_seq` is per participant and monotonic. It is capped at `last_seq`, and sending sets the sender's to the new seq.
- Unread count: `seq > max(joined_after_seq,last_read_seq)`, not authored by the viewer, not hidden. Capped at 99 per conversation in the inbox. Activity counts conversations with ≥ 1 unread.
- Peers see each other's `last_read_seq` only while `contact_allowed`. This is how "Read" labels work.

**2.2.4 Visibility.** A viewer never sees messages with `seq ≤ joined_after_seq`, nor messages from a user they have a block with in either direction (`messaging_hidden`). Messages with a null sender stay visible.

**2.2.5 Realtime (data side only).** A payload-free `changed` broadcast on `messaging:<uid>` is the signal to refetch. It is sent on: message insert (to active members not blocked with the sender), participant insert/update/delete (members plus the changed user), connection insert/update/delete (both users), block insert/delete (both users), and Active Friends group changes (`supabase/migrations/20261115030000_messaging_realtime.sql`). Failures are swallowed. The transport itself belongs to another agent.

### 2.3 Events

Visibility, categories, ordering and distance are as in E1/E2. The events directory is public. There are **no per-user filters** (no blocks, no age gating). Event identity is `listings.id` (uuid). Price is not exposed. Image URLs are passed through unchanged. The frontend accepts http and https only (`src/features/events/client.ts:31-40`). Ingestion rules are in §2.7.

### 2.4 Event picks (`event-picks-v1`)

Pool, built in SQL with service-role only (`supabase/migrations/20261128000000_conversation_event_picks.sql:69-111`):
- The peer must be the other participant of a **direct** conversation where the actor is an active member, and `contact_allowed(actor,peer)` must hold. Otherwise 42501.
- `mode` = relationship mode or null.
- Search area per person (`event_picks_private.area`, `:22-42`): the Friends area (`friends_search_preferences.preferences.searchArea.resolvedLocationRef` → `friends_search_location_refs` lat/lon, `radiusMiles`) when `location_private.usable(...)`. Otherwise the Dating area (`dating_owner_aggregates.search`). Otherwise none. Areas with radius ≤ 0 are ignored.
- Events: `listings` with `listing_type='event'`, status active or rescheduled, `now() ≤ starts_at < now()+14 days`. When the event has coordinates it must lie within **each known** radius (geodesic distance via PostGIS, miles rounded to 0.1). Events without coordinates are always kept. Ordered by `starts_at, id`, limit 200. Each event carries `viewerDistanceMiles` and `peerDistanceMiles` (null when unknown).
- Interests: each person's `user_interests.text`, sorted by C collation. The schema caps this at **20 per person**. Legacy profiles may have up to 30, which makes P1 return 503 (see Risks).

Ranking (`api/matching/event-picks-scoring.ts`):
- Text = `category \n title \n description`, normalized: NFC, lowercase, every dash variant → space, whitespace collapsed.
- `interestTerms(label)`: the label, its canonical form (`canonicalInterest` = NFC, trim, collapse spaces, lowercase, then an alias map such as `sci-fi→science fiction` and `boardgames→board games`, `shared/interests.ts:4-18`), all aliases mapping to that canonical form, and the built-in keyword list for 11 topics (`:14-26`). Any term longer than 3 characters that ends in `s` also matches its singular. A match is a whole word (Unicode letter/number boundaries). Exclusions: art ignores `latte art|state of the art|martial art(s)`; music ignores `resistance|exercise band(s)`; movies ignores `film photography` (`:39-50`).
- Relevance: `shared` = 1.0 (a viewer hit whose canonical topic is also among the peer's interests, whether or not the peer's term hit), `both` = 0.6 (each hits different topics), `viewer` or `peer` = 0.35. No hit means the event is **dropped**.
- Proximity: geometric mean over the sides with both a distance and a radius of `max(0, 1 - d/r)`. 0.5 when neither side is known.
- Soonness: `1 - hours/336`. Events in the past or more than 14 days ahead are dropped.
- Score = 0.6·relevance + 0.25·proximity + 0.15·soonness. Sort by score desc, then starts_at asc, then id asc.
- Diversity: take the top items while skipping repeated normalized category (null categories are not deduped) or repeated normalized title, up to 3.

Caching: none. The client refreshes once a minute while a chat is visible (`docs/event-picks.md:51-55`).

### 2.5 Listing compatibility (bridge to legacy meetups)

The bridge maps each listing to a hidden legacy `meetups` row through `listing_matchmaking_links`, so that opt-in can reuse `event_interest` and the legacy `get_event_matches` ranker. Source: `supabase/migrations/20261009040000_listing_matchmaking_bridge.sql`.

- **Listing exists:** a `listings` row with `listing_type='event'`. Otherwise `PT404`.
- **`available`:** `status ∈ {active, rescheduled}` and `starts_at > now()`. A null `starts_at` means not available.
- **`isInterested`:** a link exists, and `event_interest(meetup_id, actor)` exists.
- **Express (opt in):**
  1. Lock the listing `FOR UPDATE`.
  2. Require `available` (else `PT409`).
  3. Require `profiles.is_active` (else `PT409`). Discoverability is **not** checked.
  4. If there is no link, create a meetup (`host_id` null, `is_public` true, fields copied from the listing) and the link.
  5. If a link exists, re-copy the listing fields onto the meetup. If the linked meetup has a host, raise `PT409`.
  6. Insert `event_interest`; a duplicate is a no-op.
  7. The admission trigger (`supabase/migrations/20261027000000_product_prerequisites.sql:990-1005`) also requires the meetup to be public and in the future.
- **Withdraw:** lock the listing, delete the actor's interest, and return the status. Works whether or not the event is still live.
- **Matches:**
  1. Require `available`, an active profile, a link, and the actor's interest.
  2. Require the meetup to be host-null and public, with title, description, category, location_name, lat, lng, starts_at and ends_at still equal to the listing's. Otherwise `PT409` "Event changed; refresh opt-in": after ingestion edits a listing, the user must opt in again.
  3. Return `get_event_matches(meetup)`. That function returns rows only when the actor and the peer are both `discoverable` and neither has blocked the other. It excludes self, inactive profiles, and **anyone with any connection row with the actor**.
  4. Order is `person_friend_score desc`, with **no limit**.
- **Scoring weights** (`supabase/migrations/20260925000005_queue_and_matching.sql:129-203`):

  | Weight | Signal |
  |---|---|
  | 0.35 | Interest-embedding cosine |
  | 0.15 | Profile-embedding cosine. **A live Gemini call per profile.** |
  | 0.15 | Distance: `1 - km/100`, or 0.5 if unknown |
  | 0.10 | Mutual accepted connections: `min(1, n/5)` |
  | 0.05 | Activity: `last_seen_at` decaying over 30 days, 0.3 if null. Nothing writes `last_seen_at`. |
  | 0.10 | Reliability (`interaction_outcomes`), 0.5 if none |
  | 0.10 | Collaborative fit |

- `shared_interests` = the actor's labels with embedding similarity ≥ 0.65 to any of the peer's labels.

### 2.6 Event-group queue

Source: `supabase/migrations/20261009060000_event_group_queue.sql`, abbreviated **EGQ** below. None of these functions is redefined later, except `profile_valid`, whose final definition is in `supabase/migrations/20261116030000_progressive_onboarding.sql:305-326`.

> **CRITICAL: production ranking appears broken (verified by reading code, not by running it).**
> - What happens: `event_group_private.isolated_rank` (EGQ:392-424) inserts `event_interest` rows for **every candidate** while `auth.uid()` is still the worker, and the temporary meetup it inserts into has `is_public=false`.
> - Why it fails: the later admission trigger (`supabase/migrations/20261027000000_product_prerequisites.sql:990-1005`) rejects both conditions with `42501`. `rank` turns that into `PT409` "Ranking outcome uncertain" (EGQ:449-454), but only **after** it has spent every candidate's enrollment permit.
> - Effect: the worker calls `fail(scoring_uncertain)` and exits 1. Every candidate is stuck in `waiting` until they leave and rejoin.
> - Why tests miss it: the SQL test stubs `get_event_matches`, and the local runner swaps in a different ranker (`supabase/schema-sources/local-event-group-matching.sql:14-39`).
> - To confirm: check `event_group_private.jobs.failure_reason` in production. Do not port this ranker as-is.

**Eligibility: `profile_valid(actor)`**
- `profiles.is_active`.
- `discovery_allowed` (§2.1.2).
- `matching_profile_ready` (at least one interest and a stored photo).
- `friends_private.search_area_ready`:
  - a Friends search area with an unexpired location proof (verified and enabled if it is a geocoded place);
  - age 18–99 (America/New_York);
  - valid preferences.
- Structural checks:
  - username 1..80 and display_name 1..120, both trimmed;
  - bio ≤ 1000 and city ≤ 120;
  - avatar is null or a safe https URL;
  - birthdate is finite;
  - ≤ 30 distinct interests, each 1..120 characters;
  - ≤ 56 non-overlapping availability windows (**zero is allowed**).
- Not required: `friendsDiscovery`, or the full `discoverable` check.

**Listing live:** `listing_type='event'`, `status ∈ {active, rescheduled}`, and `starts_at > clock_timestamp()` (null start means not live). The frontend mirrors this rule in `src/ui/Events.tsx:231-234`.

**Queue rows:** one per `(listing, actor)`, with an `active` flag.
- **Join** (G2):
  1. Lock the listing. Require it to be live (`PT409`).
  2. Take the global profile locks.
  3. Require `profile_valid` (`PT409` "Save active matching profile first").
  4. If the actor is already active, return the current snapshot. Idempotent.
  5. Otherwise run `invalidate(listing, actor)`.
  6. Upsert the queue row: `active=true`, `revision+1`, a new `attempt_permit`, `joined_at=clock_timestamp()`.
  7. Create a one-shot enrollment permit (today a sequence `enroll_<permit>`).
  8. Insert a `pending` job `(listing, actor, revision)`.
- **Leave** (G3): no checks. If the listing exists, lock it, set `active=false`, and run `invalidate`. Always returns idle, even for an unknown listing.
- **`invalidate(listing, actor)`:**
  - Fails (`invalidated`) every pending, leased or ranked job where the actor is the anchor or a candidate.
  - Sets every active proposal on that listing that includes the actor to `cancelled`.

**Snapshot** (G1, `get_event_group_queue`). Lookup steps:
1. Unknown listing → `PT404`.
2. No active queue row → `idle`.
3. Otherwise take the newest proposal (`created_at desc, id`) containing the actor that passes `proposal_valid`:
   - found → `proposal`, with members in `expected_members` order, anchor first;
   - none → `waiting`.

The listing's status is not checked, so a user can still be `waiting` after the event has started. Each member is `{id, name: trimmed display_name, avatar: sanitized https or null}`.

**`proposal_valid`** is re-evaluated on every read; there is no stored "valid" flag. It holds when all of these are true:
- The proposal state is `active`.
- The listing is still live and its fingerprint is unchanged.
- The members are distinct, and each one has:
  - an active queue row with the same revision;
  - `profile_valid`;
  - an unchanged profile fingerprint.
- No two members have blocked each other.
- The anchor has no connection with any member.

A proposal that fails is **hidden, not cancelled**. It can reappear if the conditions are restored.

**Fingerprints** are sha256 hex of `jsonb::text`.
- Listing (EGQ:119-128): type, status, title, description, category, location_name, address, city, region, postal_code, lat, lng, and the epochs of starts_at and ends_at.
- Profile (EGQ:139-145): the **whole `profiles` row** (including `updated_at`), plus all `user_interests` rows (including `embedding`), plus all `availability` rows. Any profile save therefore invalidates in-flight jobs and proposals.

**Job state machine:**

```
pending --claim--> leased --rank--> ranked --complete--> completed
pending --invalidate--> failed('invalidated')
leased/ranked --fail--> failed (lease not expired) or expired (lease expired)
leased/ranked --reconcile, lease expired--> expired
```

- Pending jobs never expire.
- Expired leases are never reclaimed or re-run.

**claim** (`claim_event_group_job(worker_id, lease_seconds 120..600)`)
- Preconditions:
  - The worker is registered and enabled (`event_group_private.workers.actor_id = auth.uid()`, and `worker_id` matches). Otherwise `42501`.
  - `settings.scoring_enabled`. If false, return null.
- Job selection:
  - Consider up to 20 of the oldest pending jobs where:
    - the anchor's queue row is active and its revision matches;
    - the listing is live and the anchor is `profile_valid`;
    - the anchor's permit is unused and the anchor has at least one eligible peer;
    - the anchor is not in a valid proposal, and is not a candidate in another unexpired leased or ranked job.
  - Group these by listing and iterate the groups in listing-UUID order, using `SKIP LOCKED`.
- On success:
  - Lease the job (`lease_token` = a random uuid, `lease_until` = now + lease_seconds).
  - Snapshot `candidate_ids` = the anchor plus up to 7 peers. Peers are chosen FIFO by `joined_at, actor_id` from active, valid, permit-unused queue members of the same listing who have no block **and no connection row of any status** with the anchor.
  - Snapshot the queue revisions, profile fingerprints and the listing fingerprint.
  - Return `{jobId, leaseToken, eventId, anchorId}`, or null when there is no job.

**rank** (`worker_rank_event_group`)
1. Check owner, token, unexpired lease and `inputs_current`. Allowed only once per job: a second attempt raises `PT409`.
2. **Spend the enrollment permits of all candidates.** This survives rollback. Any already-spent permit raises `PT409`.
3. Run the ranker. Any error raises `PT409`.
4. Set the job to `ranked` with `ranked_ids` (at most 7, all from the candidates, never the anchor) and return `[{profile_id}]`.

Candidates who are ranked but not chosen stay `waiting` with spent permits. They can never be matched again until they rejoin (tested in `tests/integration/sql/event-group-queue.sql:298-330`), and the UI does not tell them (`src/mobile/EventGroup.tsx:73`).

**Selection** (worker, `api/event-group-worker.ts:28-38`): members = the anchor plus the first 3 distinct ranked ids. If that gives fewer than 2 members, call `fail(no_candidates)`.

**complete** (`complete_event_group_job(job, token, members[])`)
- Validation:
  - `members` must equal exactly `anchor ‖ ranked_ids[1:3]` (2..4 members, no nulls, no duplicates). Otherwise `PT409`.
  - If the job is already completed, return `{state:'completed'}` (idempotent).
  - Otherwise the job must be `ranked`, the lease unexpired, and `inputs_current`.
  - No member may be in another valid proposal for the listing, no pair of members may have a block between them, and the anchor may have no connection with any member. Otherwise `PT409`.
- Writes:
  - Insert the proposal (`active`), its members (each with their revision and fingerprint), and **one notification per member**, the anchor included.
  - Mark the job completed.
  - Fail any other pending jobs on that listing whose anchor is now a member.
- Not created: no conversation, no push (`src/mobile/EventGroup.tsx:64`), and no accept, decline or expiry step.

**fail** (`reason ∈ {no_candidates, scoring_uncertain, completion_uncertain}`, otherwise `22023`)
- If the job is completed: `PT409`.
- If leased or ranked: becomes `expired` if the lease has passed, otherwise `failed`.
- Always returns `{state:'failed'}`.

**reconcile**
- If the job is leased or ranked and the lease has expired, set it to `expired`.
- Return `{state}`, where `ranked` is reported as `leased`.

**Notifications** (N1/N2)
- The feed is the actor's newest 200 notifications whose proposal is currently valid, each with title `'Group proposal to review'`.
- Marking read keeps the first `read_at`, and only applies while the proposal is valid. An unknown or foreign id is a silent no-op.

**Locking**
- Order: listing row (`FOR UPDATE`), then **global** `LOCK TABLE profiles, user_interests, availability, blocks, connections IN SHARE MODE` (EGQ:180-188), then the job row.
- Join, claim, rank and complete all take these locks, and rank holds them across Gemini HTTP calls. This serializes the queue against every profile and social write in the app.

### 2.7 Ingestion pipelines

Path abbreviations: `fn/` = `supabase/functions/`, `mig/` = `supabase/migrations/`. Every edge function runs with `verify_jwt=false` (`supabase/config.toml:392-411,446`), so each one implements its own auth. Token comparisons use non-constant-time `!==`.

**Inventory**

| Pipeline | Today's entry | Deployed | Schedule (final) | Writes |
|---|---|---|---|---|
| Ticketmaster | `fn/ingest-ticketmaster` | **No**. Listed in `UNDEPLOYED_FUNCTIONS` (`scripts/deploy-stages.mjs:9`); `tests/deployment.test.mjs:18` asserts it is not deployed. | none | `listings`, `ingestion_runs` |
| SB Engaged metadata | `fn/ingest-sbengaged` | yes | `17 * * * *` (producer) or `20 * * * *` (mirror). Both envs run as producer. | `listings`, `ingestion_runs`, `ingestion_private.*` |
| SB Engaged photos | `fn/enrich-sbengaged` | yes | `*/5 * * * *`, producer only | `listings.image_url`, `listings.details_synced_at`, `sbengaged_photos` |
| SB Engaged export | `fn/export-sbengaged` | yes | pulled by mirrors | read only |
| Dining (Nutrislice and hospital) | `fn/ingest-nutrislice`, `fn/ingest-sbu-hospital`, batch `fn/ingest-dining` | yes | `0 10,11 * * *` UTC, gated to 06:00 America/New_York. **The cron job is paused (`active=false`) in every env**, and every release re-pauses it (`scripts/deploy-dining-schedules.mjs:7-17`). | `dining_menus`, `ingestion_runs` |
| Interest embedding | `fn/embed-interest` | yes | none. Called synchronously by a DB trigger. | `user_interests.embedding` |

Secrets and env vars: `INGEST_TOKEN`, `EMBED_SHARED_SECRET`, `GEMINI_API_KEY` and `TICKETMASTER_API_KEY` are env vars. Four Vault secrets: `pebble_project_url`, `pebble_ingest_token`, `pebble_embed_secret` and `pebble_sbengaged_export_token`. They are set by `scripts/configure-hosted.mjs:31-51` and `scripts/provision-sbengaged-sharing.mjs`.

**2.7.1 Ticketmaster** (`fn/ingest-ticketmaster/index.ts`, `fn/_shared/normalize-ticketmaster.ts`)
- Request and auth:
  - Accepts `POST` only; other methods get 405 `method_not_allowed`.
  - Auth checks, in order:
    1. `INGEST_TOKEN` unset → 500 `ingest_token_not_configured`.
    2. Header `x-ingest-token` mismatch → 401 `unauthorized`.
    3. `TICKETMASTER_API_KEY` unset → 500.
  - Body `{mode?:'smoke'|'full'='smoke', dryRun?:boolean=true}`. Errors: 400 `invalid_json` or 400 `invalid_request`. Extra keys are ignored.
- Upstream: `GET https://app.ticketmaster.com/discovery/v2/events.json` with these parameters:
  - `apikey`
  - `marketId=35`
  - `countryCode=US`
  - `source=ticketmaster`
  - `startDateTime=now`, ISO with no milliseconds
  - `endDateTime=now+7d` for smoke, `now+14d` for full
  - `sort=date,asc`
  - `size=20` for smoke, `200` for full
  - `page`: smoke fetches page 0 only; full walks every page, sleeping 250 ms between pages.
  - No timeout and no retry. Any upstream failure aborts the run with 502: `ticketmaster_unreachable`, `ticketmaster_request_failed` (plus `upstreamStatus`), `ticketmaster_invalid_json` or `ticketmaster_unexpected_response`.
- Field mapping (`normalize-ticketmaster.ts:132-184`):

  | Column | Source |
  |---|---|
  | `external_id` | `id`, trimmed. Missing → row skipped (`missing_event_id`). |
  | `title` | `name`. Missing → row skipped (`missing_event_name`). |
  | `description` | `description ?? info`. Kept as-is (no HTML strip). |
  | `category` | primary (else first) `classification.segment.name` |
  | `starts_at`, `ends_at` | `dates.start.dateTime`, `dates.end.dateTime`, parsed as UTC ISO. If end < start, end is null. Date-only events get `starts_at` null. |
  | `location_name`, `address`, `city`, `region`, `postal_code` | first venue's `name`, `address.line1`, `city.name`, `state.stateCode ?? name`, `postalCode` |
  | `latitude`, `longitude` | Kept only if both are finite and in range; otherwise both null. |
  | `image_url` | Non-fallback 16:9 image preferred, then any non-fallback, then any; largest width×height wins. |
  | `status` | `canceled`/`cancelled` → `cancelled`. `postponed`, `rescheduled` and `offsale` keep their value. Anything else → `active`. |
  | constants | `listing_type='event'`, `source='ticketmaster'`, `source_url=url`, `last_synced_at=now` |

- Writes (skipped when `dryRun`):
  1. Insert an `ingestion_runs` row (`running`).
  2. Upsert `listings` on `(source, external_id)` in batches of 200. All normalized columns are overwritten. `id`, `missed_sync_count` and `details_synced_at` are left as they are.
  3. **Retention delete, in smoke runs too.** Delete Ticketmaster rows where `ends_at < now-7d`, or where `ends_at IS NULL AND starts_at < now-7d`. Rows with a null start are never purged.
  4. Full runs only: `reconcile_ticketmaster_full_sync(window, seen_ids)`; see 2.7.7.
  5. Finish the run row with `completed` or `failed`, counts, and `error_summary`.
- 200 response body: `{status:'ok', mode, dryRun, request, received:{events,pages,totalEvents,totalPages}, normalized:{accepted,skipped,skippedByReason,sample}, storage:{dryRun,upserted}, cleanup:{removed,retentionDays:7}, lifecycle:{reset,missed,inactivated}, ingestionRun}`.
- Takedowns are a manual SQL `DELETE` (`docs/ticketmaster-takedowns.md`). There is **no denylist**, so the next full run re-inserts the event.

**2.7.2 SB Engaged metadata** (`fn/ingest-sbengaged`, `fn/_shared/sbengaged-ingestion.ts`, `parse-sbengaged-ical.ts`, `normalize-sbengaged.ts`, `sbengaged-shared-snapshot.ts`, `sbengaged-store.ts`)
- Request and auth:
  - Non-POST → 405 with an `Allow` header.
  - `INGEST_TOKEN` unset → **503**. Header mismatch → 401.
  - If `sbengaged_runtime_config()` fails, or the mode is not `producer` or `mirror` → 503 `source_mode_not_configured`.
  - Body is at most 8192 bytes and strict: `{mode:'full'|'smoke'='smoke', dryRun:boolean=true, refreshDetails?:false}`. Anything else → 400 `invalid_request_use_paced_photo_queue`.
- Producer source: `GET https://sbengaged.stonybrook.edu/ical/stonybrook/ical_stonybrook.ics`.
  - Redirects are followed manually, at most 2. Each target must be on origin `sbengaged.stonybrook.edu` or `static-prod-us-east-1.campusgroups.com` with the same path and no query.
  - 30 s timeout. Response capped at 16 MiB.
  - On 429 or 403: call `sbengaged_origin_cooldown(max(403 ? 3600 : 300, Retry-After))`, then fail with `source_rate_limited`.
  - Must start with `BEGIN:VCALENDAR`, end with `END:VCALENDAR`, and have balanced `VEVENT`s.
- Mirror source: `POST https://wacgxhsdhrqigrmqaonc.supabase.co/functions/v1/export-sbengaged` (production, hardcoded) with header `x-export-token`. Never scrapes.
  - Snapshot must be valid: `version=1` and `complete=true`.
  - `generatedAt` is at most 3 h old and at most 5 min in the future.
  - Window is at most 31 d and ends in the future.
  - At most 20,000 events, with unique numeric ids and canonical URLs. Fields are copied from an allowlist only.
- Window: `[now, now+30d)`. Keep events where `startsAt < end` and `coalesce(endsAt, startsAt) >= start`.
- iCal parsing:
  - Unfold continuation lines, decode quoted-printable, unescape `\n \, \; \\`.
  - `DTSTART`/`DTEND` are accepted **only as UTC `…Z`**. Events with TZID or all-day dates are silently dropped.
  - `category` = the `CATEGORIES` value whose `X-CG-CATEGORY=event_type`.
  - `description` drops the trailing `---\nEvent Details: <url>` line.
  - `external_id` = the numeric `?id=` from `URL`. `source_url` becomes `https://sbengaged.stonybrook.edu/rsvp?id=<id>`.
  - Placeholder locations ("sign in to …", "private location", …) become null. Address and coordinates are always null. `status='active'`.
- Whole-run failures: any in-window event fails normalization (`calendar_event_invalid`), the window is empty (`empty_calendar_window`), or ids repeat (`duplicate_calendar_events`). Smoke mode truncates to 20 rows.
- Writes (skipped when `dryRun`; a dry run still fetches and ignores the cooldown):
  1. `sbengaged_begin_sync(mode)`. If the result is busy or cooldown, return 200 `{status:'busy'|'cooldown',…}` with no run row.
  2. Insert an `ingestion_runs` row.
  3. `sbengaged_upsert_events` in chunks of 100.
  4. `sbengaged_finish_sync`: reconcile, prune and snapshot happen only here.
  5. Mark the run completed.
  6. `finally`: `sbengaged_release_sync`.

  On error → 502 `{error: code or 'event_sync_failed', runId}`, and the run row is marked failed.
- Retention: in `finish`, delete SB Engaged rows where `coalesce(ends_at, starts_at) < now-2d`.

**2.7.3 SB Engaged photo worker** (`fn/enrich-sbengaged`, `fn/_shared/sbengaged-photo-worker.ts`)
- Request: `POST` with header `x-ingest-token`. Responses:
  - 200 `{state:'idle'|'partial'|'cooldown'|'busy'|'disabled', processed}`.
  - If the mode is not producer: `{state:'disabled', processed:0}`.
  - Any throw → 502 `photo_cycle_unconfirmed`.
- Upstream: `POST https://sbengaged.stonybrook.edu/api/v2/graphql` with query `EventPoster` and `variables.id = btoa('stonybrook:Event:<externalId>')`. Anonymous, 10 s timeout, 2 MiB cap, `redirect: error`.
- Outcomes and retry delay:

  | Upstream result | Outcome | Retry after |
  |---|---|---|
  | 429 | `rate_limited` | Retry-After (default 300) |
  | 403 | `rate_limited` | ≥ 3600 s |
  | GraphQL `RATE_LIMITED` or `TOO_MANY_REQUESTS` | `rate_limited` | Retry-After |
  | `EVENT_NOT_AVAILABLE` | `unavailable` | 86400 s |
  | `photo: null` | `no_photo` | 86400 s |
  | valid http(s) URL | `photo` | — |
  | anything else | `failed` | backoff `min(21600, 60·2^min(failures,8)) + rand(0..30)` s |

- Cycle:
  1. `sbengaged_claim_photos()` returns at most 10 jobs.
  2. Process jobs with a 1 s sleep between them. Stop after 50 s or after 3 failures.
  3. If any job is rate-limited: set the cooldown first, complete that job, and stop.
  4. `finally`: `sbengaged_release_photos`.
- Images are **hotlinked**: `listings.image_url` holds the remote URL. No storage bucket is used. `no_photo` keeps the previous image (coalesce).
- `fn/_shared/sbengaged-detail-enrichment.ts` (HTML/JSON-LD/og:image scraping) is used only by local `scripts/backfill-local-event-images.ts`.

**2.7.4 SB Engaged export** (`fn/export-sbengaged`)
- Request: `POST` with header `x-export-token`, which must equal Vault `pebble_sbengaged_export_token`. Otherwise 401.
- Not in producer mode → 503 `source_unavailable`.
- 200: body = `sbengaged_export_snapshot()`, sent with `Cache-Control: private, no-store`.
- Any failure → 503 `fresh_snapshot_unavailable`.

**2.7.5 Dining** (`fn/_shared/dining-ingestion.ts`, `nutrislice-menus.ts`, `hospital-menus.ts`, `dining-batch-ingestion.ts`)
- Common handler:
  - Request and auth:
    - Non-POST → 405. `INGEST_TOKEN` unset → **500**. Bad token → 401.
    - Body over 8192 bytes → 413. Bad JSON → 400 `invalid_json`.
    - Body `{mode:'smoke'|'full'='smoke', dryRun=true, startDate=YYYY-MM-DD (default: New York today), locations?: ≤30 slugs ^[a-z0-9-]{1,100}$}`. Invalid → 400 `invalid_request`.
  - Window: `[startDate, +1d)` for smoke, `[startDate, +7d)` for full.
  - Run status and HTTP code:

    | Issues | Rows | Run status | HTTP |
    |---|---|---|---|
    | none | any (including zero) | `completed` | 200 |
    | some | some | `partial` | 200 |
    | some | none | `failed` | 502 |

  - Writes:
    - Upsert `dining_menus` on `(source, external_id)` in batches of 100. Each row is replaced whole: `items` is replaced and dishes no longer listed disappear.
    - Retention runs only on full + completed runs: delete the source's rows with `menu_date < NY today - 7d`.
    - The `ingestion_runs` row stores the window dates as UTC midnight.
  - Response body: `{status, source, mode, dryRun, window, received, normalized:{accepted,skipped,sample(3)}, storage, cleanup:{removed,retentionDays:7}, errors:[{code,resource?}], ingestionRun}`.
  - On an exception → 502 `{error: stage, runId, storage}`. Stages: `ingestion_run_start_failed`, `menu_scrape_failed`, `dining_menus_upsert_failed`, `old_dining_menus_cleanup_failed`, `ingestion_run_finish_failed`.
- Nutrislice (no API key):
  - Requests:
    - `GET https://stonybrook.api.nutrislice.com/menu/api/schools/?format=json`
    - then `…/menu/api/weeks/school/{locId}/menu-type/{menuId}/{Y}/{M}/{D}/?format=json`, once per Sunday-aligned week.
  - Limits: concurrency 4, 90 s overall budget (unstarted requests are recorded as `menu_request_deferred`), 15 s per request, 12 MiB per response, no retry.
  - Menu selection:
    - Smoke: the first menu type per location, at most 3 locations, with east-side and west-side dining first.
    - Full: all `active_menu_types`.
  - Menu row: `external_id = '<loc>:<menu>:<date>'`, `source_url = https://stonybrook.nutrislice.com/menu/<loc>/<menu>/<Y/M/D>`.
  - Item fields:

    | Field | Source |
    |---|---|
    | `external_id` | `item.id ?? food.id ?? name` |
    | `name` | `food.name` |
    | `station` | last section header |
    | `description`, `ingredients`, `image_url` | food record |
    | `price` | `item.price ?? food.price` |
    | `nutrition` | `rounded_nutrition_info`: finite numbers or null |
    | `serving_size` | `{amount, unit}` |
    | `labels` | enabled `food_icons` names, deduped |

  - Other cases:
    - Text-only items become `notices`.
    - Blank lines and the known placeholder are skipped.
    - Any other non-food item fails with `nutrislice_invalid_item`.
    - `has_unpublished_menus` fails with `nutrislice_unpublished_menu`.
    - A missing day is recorded as `nutrislice_missing_day` and is never stored as an empty menu.
- SBU hospital:
  - Location: only `market-place-cafe`; any other slug → `unknown_location`.
  - Sources:
    - Scrape `https://www.stonybrookmedicine.edu/diningservices/locations` (2 MiB cap). The "Weekly Menu" section must link 1–8 Google Docs.
    - For each, fetch `https://docs.google.com/document/d/<id>/export?format=txt` (1 MiB cap).
    - 60 s overall, 15 s per request.
  - Parsing:
    - The text must contain "Marketplace Café Menu" and "Week of".
    - Day headings look like `Weekday, Month D[, YYYY]`. A missing year is inferred within ±45 days, and the weekday must match.
    - Item lines must be bullets; any other line → `hospital_unrecognized_menu_line`.
    - `labels` come from an allowlist: vegetarian, vegan, heart healthy, gluten-friendly, dairy free.
    - A week may span at most 6 days.
    - If documents conflict for a date, that date is dropped (`hospital_conflicting_menu_documents`).
  - Row: `external_id = 'market-place-cafe:daily:<date>'`, `location_name = 'The Market Place Café'`, `menu_slug = 'daily'`.
- Batch (`fn/ingest-dining`):
  - Runs both sources in parallel. A thrown source becomes `{httpStatus:502, status:'failed', error:'dining_source_unavailable'}`.
  - Response: `{status: ok | partial | failed, results:[…without sample]}`.
  - HTTP status = the first failing source's status (Nutrislice is checked first), otherwise 200.

**2.7.6 Interest embeddings** (`fn/embed-interest`, `fn/_shared/embedding.ts`)
- Request and auth:
  - `POST` only.
  - `EMBED_SHARED_SECRET` or `GEMINI_API_KEY` unset → 503 `embedding_not_configured`. This check runs **before** auth.
  - Header `x-embed-secret` mismatch → 401.
  - Raw body over 16384 chars → 413.
  - Body `{text}` or `{interestText}`: non-blank, at most 10,000 chars. Otherwise 400 `invalid_input`.
  - All responses carry `Cache-Control: no-store`.
- Provider call: `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent` with header `x-goog-api-key` and body `{model:'models/gemini-embedding-001', content:{parts:[{text}]}, outputDimensionality:3072}`. 1.8 s timeout, no retry.
- Responses:
  - 200 `{embedding:number[3072]}`.
  - Provider failure → 502 `embedding_unavailable`.
  - Wrong vector shape → 502 `invalid_embedding`.
- DB side:
  - Trigger `trg_user_interests_embed`, `BEFORE INSERT OR UPDATE OF text ON user_interests`, sets `embedding := get_gemini_embedding(text)` and swallows any error to `null` (`mig/20261027000000_product_prerequisites.sql:199-208`).
  - `get_gemini_embedding` is service_role-only. It reads Vault, makes a **synchronous** pgsql-http call to the edge function with a 2 s timeout, and validates 3072 finite values (`mig/20261016130000_hosted_services.sql:5-41`).
  - Storage is `double precision[]`, not pgvector. Similarity is `vec_similarity`, a clamped dot product.
  - There is no backfill job.
  - Legacy `get_recommended_meetups` calls Gemini synchronously at query time through `meetup_embedding`/`profile_embedding` (`mig/20260925000002_embeddings.sql:163-187`).

**2.7.7 Ingestion RPCs** (all service_role-only; `sbengaged_*` are security definer)

| RPC | Behavior |
|---|---|
| `reconcile_ticketmaster_full_sync(starts, ends, seen text[])` → `(reset, missed, inactivated)` (`mig/20260919170000:100-141`) | Seen rows: reset `missed_sync_count` to 0.<br>Unseen rows whose `starts_at` is in the window and whose status is not cancelled/postponed/rescheduled: `missed_sync_count += 1`. At 2, set `status='inactive'`.<br>Reactivation relies only on the upsert overwriting `status`. |
| `reconcile_sbengaged_full_sync` | Same logic for `source='sbengaged'`. |
| `sbengaged_runtime_config()` | Returns `{mode, exportToken (Vault), sharedUrl}`. Raises if the mode is unset or the token is missing. |
| `sbengaged_begin_sync(mode)` | Locks the control row.<br>Returns `busy` if `sync_until > now`, or `cooldown` (producer only).<br>Otherwise issues a 3-minute lease token and returns it. |
| `sbengaged_upsert_events(token, rows ≤ 100)` | Validates the lease and each row, then upserts on `(source, external_id)`.<br>**Producer:** never writes `image_url` or `details_synced_at`. Enqueues a photo job: due now if the listing was never checked; otherwise `details_synced_at` + 6 h if it has a photo and starts within 2 d, else + 24 h. On conflict, `next_attempt_at` can only be lowered.<br>**Mirror:** takes the incoming image only if the incoming `details_synced_at` is ≥ the stored one. |
| `sbengaged_finish_sync(token, starts, ends, seen, full)` | Window must be ≤ 31 d.<br>If `full`, runs reconcile.<br>Deletes rows ended more than 2 d ago.<br>Producer + full: stores the snapshot (`version:1`, `complete`, `generatedAt`, `window`, events without images) in the control row.<br>Clears the lease. |
| `sbengaged_release_sync(token)` | Clears the lease if the token matches. |
| `sbengaged_export_snapshot()` | Requires producer mode and a snapshot ≤ 3 h old.<br>Merges the current `image_url`/`details_synced_at` (inner join, so deleted rows are dropped). |
| `sbengaged_claim_photos()` | Returns `disabled`, `cooldown` or `busy` when blocked. Busy means `photo_until > now` or `photo_next_run_at > now`.<br>Otherwise sets a photo token (3 min) and `photo_next_run_at = now+5min`. This is a **global 5-minute budget**, even after release.<br>Leases ≤ 10 due rows (`SKIP LOCKED`, status active/rescheduled, not ended). Order: starting within 2 d first, never-checked first, then `next_attempt_at`, `starts_at`, `id`. |
| `sbengaged_origin_cooldown(seconds ≥ 1)` | `cooldown_until = greatest(cur, now+s)`. Blocks both sync and photo claims. |
| `sbengaged_complete_photo(id, token, outcome, image, retry, http)` | Requires valid control and row leases.<br>`photo`/`no_photo`: `image_url = coalesce(new, old)`, `details_synced_at = now`, next attempt +6 h (photo, starts within 2 d) or +24 h, `failures = 0`.<br>Any other outcome: next attempt = now + retry, `failures += 1`.<br>Always: `attempts += 1`, clear the lease. |
| `sbengaged_release_photos(token)` | Clears row and control photo leases. `photo_next_run_at` stays. |

**2.7.8 Test-asserted behaviors to keep** (from `tests/unit/sbengaged-month-sync.test.ts`, `tests/integration/sql/sbengaged-month-sync.sql`, `tests/unit/dining-*.test.ts`, `tests/integration/sql/dining-{cron,menus}.sql`, `tests/unit/embedding.test.ts`, `tests/integration/sql/hosted-services.sql`, and the Ticketmaster normalizer tests)
- **Auth and config errors fail before any network or storage call.**
- **SB Engaged sync:**
  - One feed request per sync; upserts chunked 100/100/5.
  - No reconcile or prune after a truncated feed or a failed upsert; the lease is still released.
  - An active cooldown skips the network entirely.
  - The mirror never scrapes and rejects forged, stale or `javascript:` snapshots.
- **SB Engaged photo worker:**
  - 1 s pacing; a 429 stops the cycle with the cooldown persisted before `complete`.
  - Caps: 10 jobs per claim and one claim per 5 minutes; manual triggers cannot bypass this.
  - Mirrors never enqueue photo work.
  - Metadata syncs never overwrite worker images.
- **Dining:**
  - Cleanup runs only on full runs that complete, with cutoff New York today − 7 d. A partial run keeps its rows.
  - The 06:00 New York gate holds across DST, with a same-day skip.
- **Embeddings:** must have exactly 3072 dimensions; inputs over 10,000 chars raise 22023.

---

## 3. Background workers and scheduled jobs

| Job | Trigger / schedule (today) | Auth / credentials | Locking / concurrency | Rewrite replacement |
|---|---|---|---|---|
| Event-group worker (`api/event-group-worker-main.ts`) | Cloud Run Job `pebble-event-group-worker[-sandbox]`, launched by Cloud Scheduler every 2 minutes (`*/2 * * * *` UTC). One task, `max-retries=0`, `task-timeout=120s`, 1 CPU, 512Mi, 30 s attempt deadline (`scripts/deploy-workers.mjs:25-36`, `release.yml:135`). | Signs in as a normal user with the password grant, using `EVENT_GROUP_WORKER_CREDENTIALS_JSON` = `{email, password≥24}`. Legacy fallback: `EVENT_GROUP_WORKER_JWT`. Uses the public key. The worker must also be registered in `event_group_private.workers` (`enabled`), and `settings.scoring_enabled` must be true. Gates: `EVENT_GROUP_WORKER_ENABLED=true` and `MATCHMAKING_SCORING_ENABLED=true`, otherwise the worker logs "paused" and exits 0. `EVENT_GROUP_WORKER_ID` defaults to `local-worker`. | `maxJobs=3`, `timeoutMs=15000`, `leaseSeconds=120`. Leases plus `SKIP LOCKED`; no retries. Exit code 1 on an `uncertain` outcome or any throw. Diagnostics carry only `{stage, reason}`. Worst case is 3 jobs × 5 calls × 15 s, which exceeds the 120 s task timeout. | An in-process or cron job calling service functions directly, with a DB-native lease on `jobs`. |
| SB Engaged ingest | pg_cron `pebble-ingest-sbengaged`: `17 * * * *` for producer, `20 * * * *` for mirror. It calls `hosting_private.ingest_sbengaged()`, which does `net.http_post(<project>/functions/v1/ingest-sbengaged, x-ingest-token, {"mode":"full","dryRun":false}, 120 s)`. The schedule is set on each release by `scripts/configure-sbengaged-sync.mjs` via `configure_sbengaged_schedules(mode)` (`supabase/migrations/20261117040000_sbengaged_producer_every_environment.sql:3-20`). | Vault `pebble_project_url` and `pebble_ingest_token`; edge `INGEST_TOKEN`. | Control-row `FOR UPDATE`, a 3-minute lease token, and an origin cooldown. | External cron plus a job runner. |
| SB Engaged photo worker | pg_cron `pebble-enrich-sbengaged`, `*/5 * * * *`, producer only. Calls `hosting_private.enrich_sbengaged()` (`supabase/migrations/20261116020000_sbengaged_month_sync.sql:202-212`). | Same tokens as above. | A global 5-minute budget, 3-minute photo token, per-row leases with `SKIP LOCKED`, at most 10 jobs per run, 1 s pacing, 50 s per run. | Same. |
| Dining batch | pg_cron `pebble-ingest-dining`, `0 10,11 * * *` UTC. The function runs only when it is 06:00 in America/New_York and only once per New York date (`hosting_private.dining_schedule_state FOR UPDATE`). **The job is paused in every environment** (`scripts/deploy-dining-schedules.mjs:7-17`). | Vault URL (must match `^https://[a-z]{20}\.supabase\.co$`) and token. | Once per date, enforced through the state row. | A daily job at 06:00 America/New_York. |
| Ticketmaster | Not scheduled and not deployed. | `INGEST_TOKEN`, `TICKETMASTER_API_KEY`. | None (concurrent runs are possible). | Decide whether it is in scope. |
| Interest embeddings | Synchronous: the `BEFORE INSERT/UPDATE OF text` trigger on `user_interests` makes a pgsql-http call to the edge function, then to Gemini, with a 2 s timeout. On failure the embedding is null and there is no backfill. | Vault `pebble_embed_secret`; edge `EMBED_SHARED_SECRET` and `GEMINI_API_KEY`. | None. | Move into app code or an async job. Add a backfill. |
| Push outbox | Rows are enqueued by triggers in this domain. The dispatcher belongs to the push domain. | — | Partial unique index for dedupe. | Enqueue inside the same transaction as the message or connection write. |
| Realtime `changed` / `typing` | `realtime.send` runs synchronously in DB triggers and in `messaging_typing`. | Supabase Realtime private channels `messaging:<uid>`. | Failures are swallowed. | A pub/sub layer (for example Postgres `LISTEN/NOTIFY` plus WebSocket/SSE), and the frontend subscription must change. |
| Other pg_cron jobs, out of this domain but in the same cron | `pebble-map-cache-purge` `*/15` (`supabase/migrations/20261117030000_map_cache_purge_cron.sql`); `pebble-active-friends-expiry-v1` every minute (`supabase/migrations/20261028000300_active_friends.sql:640-642`). | — | — | — |

---

## 4. Data model (final state, this domain)

Legend: **MIGRATE** = user data that must move to production; **RE-INGEST** = can be rebuilt from upstream sources; **DERIVED** = recomputable or ephemeral.

### 4.1 Social and messaging

**`public.connections`** — MIGRATE (`supabase/migrations/20260925000000_init_schema.sql:118-135`)
| column | type | notes |
|---|---|---|
| id | bigint identity PK | Referenced by `relationship_modes.connection_id` and `revoked_connections.connection_id`. Ids must be preserved. |
| user_a, user_b | uuid FK profiles ON DELETE CASCADE | CHECK `user_a < user_b`. UNIQUE `(user_a,user_b)`. |
| status | text not null default 'pending' | CHECK in (`pending`,`accepted`) |
| initiated_by | uuid not null FK profiles | CHECK initiated_by ∈ {user_a,user_b} |
| created_at | timestamptz default now() | Set to `statement_timestamp()` by the guard trigger. C7 matches it exactly. |
| responded_at | timestamptz | Set on accept. |

Indexes: `(user_a)`, `(user_b)`, `(status)`. Triggers (final): BEFORE `social_discovery_admission`, `trg_connections_before_insert` (normalize, block → CON02, allowance → CON04, log), and `zz_safety_connections_guard`. AFTER `messaging_sync_connection`, `messaging_realtime_connection`, `push_on_connection_request` (insert), and `push_on_connection_accepted` (pending→accepted).

**`public.connection_request_log`** — MIGRATE (the allowance window is 24h, so only the last 24h matters). Columns: `initiated_by uuid not null FK auth.users ON DELETE CASCADE`, `created_at timestamptz not null default now()`. Index `(initiated_by, created_at)`. No PK.

**`public.blocks`** (owned by the safety domain; read here) — MIGRATE. `(blocker_id, blocked_id)` PK, both FK profiles cascade, `created_at`.

**`safety_private.revoked_connections(connection_id bigint PK)`** — MIGRATE. It has no FK, and its rows are permanent.

**`social_private.relationship_modes`** — MIGRATE. `user_a,user_b uuid FK profiles cascade`, PK `(user_a,user_b)`, CHECK `user_a<user_b`, `connection_id bigint UNIQUE FK connections ON DELETE SET NULL`, `mode text CHECK in (friends,dating)`.

**`social_private.send_requests`** — MIGRATE (idempotency keys; could be pruned to recent rows). `actor_id uuid FK auth.users cascade`, `request_id uuid`, `message_id uuid FK messages cascade`, PK `(actor_id,request_id)`.

**`public.conversations`** — MIGRATE (`supabase/migrations/20261013125000_messaging.sql:26-34`). `id uuid PK default gen_random_uuid()`, `kind text CHECK in ('direct','event_group')`, `source_key text UNIQUE not null`, `last_seq bigint not null default 0`, `created_at timestamptz default now()`.

**`public.conversation_participants`** — MIGRATE. PK `(conversation_id,user_id)`. `conversation_id FK conversations cascade`, `user_id FK auth.users cascade`, `joined_at timestamptz default now()`, `joined_after_seq bigint default 0`, `last_read_seq bigint default 0`, `left_at timestamptz`. Partial index `(user_id) where left_at is null`.

**`public.messages`** — MIGRATE. `id uuid PK`, `conversation_id FK cascade`, `seq bigint CHECK >0`, `sender_id uuid` (nullable), `body text CHECK 1..2000 chars and contains a non-space`, `created_at timestamptz default now()`, `client_request_id uuid not null`. UNIQUE `(conversation_id,seq)` and `(conversation_id,sender_id,client_request_id)`. FK `(conversation_id,sender_id)` → participants `ON DELETE SET NULL (sender_id)`. Index `(sender_id,created_at) where sender_id is not null`.

**`public.push_outbox`, `public.push_devices`** (owned by the push domain; written by triggers here) — outbox is DERIVED, devices are MIGRATE. `push_outbox.kind ∈ {message, connection_request, connection_accepted, dating_match}`. Partial unique index `(user_id,kind,ref) where sent_at is null`.

Inputs read from other domains: `profiles` (display_name, avatar_url, is_active, birthdate, …), `auth.users` (is_anonymous, deleted_at, banned_until), `account_settings`, `detailed_settings`, `user_interests`, `availability`, `photo_private.photos`, `friends_search_preferences`, `friends_search_location_refs`, `dating_owner_aggregates`, `dating_search_location_refs`, and `location_private.*`.

### 4.2 Events, listings, event groups, dining, ingestion

**`public.listings`** — **MIGRATE**. Sources: `mig/20260919170000_create_listings_foundation.sql:1-38`, plus `details_synced_at` from `mig/20260920230000:1-2`.

Why it must be migrated rather than re-ingested:
- Re-ingesting would mint new UUIDs. That breaks the cascading FKs below, every shared `/events/<id>` chat card, and the event-group state.
- Ticketmaster rows cannot be re-ingested, because that pipeline is not deployed.
- Photo state takes hours of paced lookups to rebuild.

| column | type | null | default |
|---|---|---|---|
| id | uuid PK | no | gen_random_uuid() |
| listing_type | text CHECK in (event, restaurant, park) | no | 'event' |
| title | text, non-blank | no | |
| description, category | text | yes | |
| starts_at, ends_at | timestamptz (CHECK ends_at ≥ starts_at) | yes | |
| location_name, address, city, region, postal_code | text | yes | |
| latitude, longitude | double precision (both or neither, in range) | yes | |
| image_url | text | yes | |
| status | text CHECK in (active, inactive, offsale, cancelled, postponed, rescheduled) | no | 'active' |
| source, external_id | text, non-blank | no | |
| source_url | text | yes | |
| last_synced_at | timestamptz | yes | |
| missed_sync_count | int ≥ 0 | no | 0 |
| created_at, updated_at | timestamptz (`set_listings_updated_at` trigger) | no | now() |
| details_synced_at | timestamptz | yes | |

- Constraints: UNIQUE `(source, external_id)`. Index `(listing_type, status, starts_at)`.
- Access: RLS is enabled with no policies. Privileges are revoked from anon and authenticated; only `service_role` has CRUD.
- **Inbound FKs are all `ON DELETE CASCADE`.** As a result, retention deletes from ingestion also cascade into user data:
  - `event_interests.event_id`
  - `event_groups.event_id`
  - `event_group_private.{queue,proposals,jobs}.listing_id`
  - `listing_matchmaking_links.listing_id`
  - `ingestion_private.sbengaged_photos.listing_id`

**`public.ingestion_runs`** — **DERIVED** (operational log; migrate only if history matters). Source: `mig/20260919170000:40-69`.
- Columns:
  - `id uuid PK`
  - `source text` (no CHECK). Values seen: ticketmaster, sbengaged, nutrislice_sbu, sbu_hospital.
  - `mode` CHECK in (smoke, full)
  - `status` CHECK in (running, completed, partial, failed), default `running`
  - `window_starts_at`, `window_ends_at`
  - `started_at` default now()
  - `finished_at`, with CHECK `finished_at ≥ started_at`
  - counters, int not null default 0: `request`, `fetched`, `accepted`, `skipped`, `upserted`, `reset`, `missed`, `inactivated`, `deleted`. Only the first five have a CHECK ≥ 0.
  - `error_summary jsonb` default `'[]'`
  - `created_at`, `updated_at`
- Index `(source, started_at desc)`.
- No retention.

**`public.dining_menus`** — **RE-INGEST**. Covers a forward 7-day window; past days would be lost. No inbound FKs. Source: `mig/20261115010000_dining_menu_ingestion.sql:3-28`.
- Columns:
  - `id uuid PK`
  - `source` CHECK in (nutrislice_sbu, sbu_hospital)
  - Text, non-blank: `external_id`, `location_slug`, `location_name`, `menu_slug`, `menu_name`
  - `menu_date date`
  - `source_url text`
  - `items jsonb` default `'[]'`, must be an array
  - `notices jsonb` default `'[]'`, must be an array
  - `last_synced_at timestamptz`
  - `created_at`, `updated_at`
- Unique constraints: `(source, external_id)` and `(source, location_slug, menu_slug, menu_date)`.
- Index: `(menu_date, source, location_slug)`.
- Access: service_role only.
- `items[]` elements follow `DiningItemSchema`.

**`ingestion_private.sbengaged_control`** — singleton. Migrate `mode` and `cooldown_until`; the rest is ephemeral. Source: `mig/20261116020000_sbengaged_month_sync.sql:6-16`.
- Columns:
  - `singleton bool PK`
  - `mode` CHECK in (disabled, producer, mirror)
  - `cooldown_until` default -infinity
  - `sync_token`, `sync_until`
  - `photo_token`, `photo_until`
  - `photo_next_run_at` default -infinity
  - `snapshot jsonb`
  - `updated_at`
- Access: all privileges are revoked, including from service_role. It is reachable only through the definer RPCs.

**`ingestion_private.sbengaged_photos`** — migrate this to keep the backoff state, so upstream is not re-hammered. Source: `mig/20261116020000:18-31`.
- Columns:
  - `listing_id uuid PK FK listings CASCADE`
  - `next_attempt_at` default now()
  - `checked_at`
  - `outcome` CHECK in (pending, photo, no_photo, unavailable, failed, rate_limited)
  - `attempts`, `failures`
  - `lease_token`, `lease_until`
  - `last_http_status`
- Index `(next_attempt_at)`.

**`hosting_private.dining_schedule_state`** — **DERIVED**. Source: `mig/20261117010000:2-10`.
- Columns: `singleton bool PK`, `last_scheduled_date date`, `request_id bigint`, `scheduled_at`.

**`user_interests.embedding double precision[]`** — **MIGRATE**. Recomputing costs paid API calls and no backfill exists.

Storage buckets used by ingestion: none.

**Listing compatibility and legacy meetups**

| Table | Columns, constraints and indexes | Migrate? |
|---|---|---|
| `public.listing_matchmaking_links` (`supabase/migrations/20261009040000_listing_matchmaking_bridge.sql:3-9`) | `listing_id uuid` PK → listings, ON DELETE CASCADE<br>`meetup_id bigint` NOT NULL UNIQUE → meetups, ON DELETE RESTRICT | **MIGRATE** (consent bridge). A listing delete orphans its meetup. |
| `public.meetups` (`supabase/migrations/20260925000000_init_schema.sql:64-80`) | `id bigint` identity PK<br>`host_id uuid` → profiles, cascade (null for bridged rows)<br>`title` NOT NULL<br>`description`, `category`, `location_name`, `latitude`, `longitude`<br>`starts_at` NOT NULL<br>`ends_at`, `max_attendees`<br>`is_public` default true<br>`created_at`<br>Index on `starts_at` | MIGRATE the bridged rows, because `event_interest` references their ids. |
| `public.event_interest` (init_schema:93-101) | `(meetup_id → meetups cascade, profile_id → profiles cascade)` PK<br>`note text` ≤ 1000 (trigger)<br>`created_at`<br>Admission trigger at `supabase/migrations/20261027000000_product_prerequisites.sql:1005` | **MIGRATE** (compatibility opt-in) |
| `public.meetup_attendees` | `(meetup_id, profile_id)` PK, `status` ∈ going/maybe/declined, `joined_at` | Legacy. Check whether production has any rows. |

**Legacy event company** (`supabase/migrations/20261002120000_event_company.sql`). The API and UI no longer call it; the `/company` routes return 404.

| Table | Columns, constraints and indexes | Migrate? |
|---|---|---|
| `public.event_profiles` | `user_id` PK → auth.users cascade<br>`display_name` 1..80 characters | Check production. It is still a fallback display name in `messaging_participants_json`. |
| `public.event_interests` | `(event_id → listings cascade, user_id → event_profiles cascade)` PK<br>`created_at` | Check production. |
| `public.event_groups` | `id uuid` PK<br>`event_id` → listings cascade<br>`unique(id, event_id)` | Check production. |
| `public.event_group_members` | PK `(event_id, user_id)`<br>`group_id` FK `(group_id, event_id)` → groups cascade<br>FK `(event_id, user_id)` → event_interests cascade<br>Index on `group_id`<br>Trigger `messaging_sync_event_group_member` | Check production. Tied to `conversations` rows with `kind='event_group'`. |

**Event-group queue** (`event_group_private`, EGQ:10-81). All of these tables have every privilege revoked, RLS enabled and no policies.

| Table | Columns, constraints and indexes | Migrate? |
|---|---|---|
| `settings` | `singleton bool` PK<br>`scoring_enabled bool` default false | Config |
| `workers` | `actor_id uuid` PK → auth.users cascade<br>`worker_id text` UNIQUE, matches `^[a-zA-Z0-9_-]{1,64}$`<br>`enabled` default false | Config. The rewrite likely replaces this with service credentials. |
| `queue` | PK `(listing_id → listings cascade, actor_id → profiles cascade)`<br>`revision bigint` > 0, default 1<br>`attempt_permit uuid` UNIQUE<br>`active` default true<br>`joined_at` default `clock_timestamp()` | **MIGRATE** (consent). Permit-spent state lives in dynamic sequences `event_group_private.enroll_<hex>`. Convert it to a column. |
| `proposals` | `id` PK<br>`listing_id` → listings cascade<br>`anchor_id` → profiles cascade<br>`expected_members uuid[]` (2..4, no nulls, `[1]` = anchor)<br>`listing_fingerprint`<br>`state` ∈ active/cancelled<br>`created_at`<br>`unique(id, listing_id)` | **MIGRATE** |
| `members` | PK `(proposal_id, actor_id)`<br>`listing_id`, `queue_revision`, `profile_fingerprint`<br>FK → proposals cascade<br>FK `(listing, actor)` → queue cascade | MIGRATE. The fingerprints only stay valid if the hashing algorithm is identical. |
| `notifications` | `id` PK<br>`proposal_id`, `actor_id`<br>`read_at`, `created_at`<br>`unique(proposal_id, actor_id)`<br>FK → members cascade<br>Index `(actor_id, created_at desc, id)` | **MIGRATE** (read state) |
| `jobs` | `id`<br>`listing_id`, `anchor_id`, `anchor_revision`<br>`state` ∈ pending/leased/ranked/completed/failed/expired<br>`owner_id` → auth.users, set null<br>`lease_token`, `lease_until`<br>`candidate_ids` ≤ 8<br>`queue_revisions jsonb`, `profile_fingerprints jsonb`, `listing_fingerprint`<br>`ranked_ids` ≤ 7<br>`proposal_id` → proposals, set null<br>`failure_reason` ∈ invalidated/no_candidates/scoring_uncertain/completion_uncertain<br>`created_at`<br>`unique(listing, anchor, anchor_revision)`<br>Index `(state, created_at, id)` | DERIVED. Only pending jobs matter. |
| dynamic sequences `enroll_<permit>`, `rank_<job>` | Never dropped, so they grow without bound | Convert to columns |

---

## 5. Cross-domain coupling and open questions

### 5.1 Coupling
- **Auth:** every Bearer route depends on Supabase-issued JWTs and `auth.users` (`is_anonymous`, `deleted_at`, `banned_until`). The rewrite needs a JWT verifier compatible with the frontend's session, plus a `users` table with those columns.
- **Discoverability** (§2.1.2) reads the profile, account settings, detailed settings, interests, availability, photos, and friends/dating preferences. All of these belong to other domains, but the gate is evaluated here on every request and accept.
- **Blocks/safety:** the block writer must also revoke connection ids (§2.1.4) and emit realtime events.
- **Active Friends groups:** typing with `isGroup=true` (M6) and the frontend group chat (`src/ui/Messages.tsx:215,224,290,313` through `matchingClient`) live in the active-friends domain. `ConversationKindSchema` includes `friends_group`, but this API never emits it.
- **Push:** message and connection triggers enqueue `push_outbox` rows. The dispatcher lives in the push domain.
- **Realtime:** DB triggers call `realtime.send` (Supabase Realtime). The rewrite needs an equivalent per-user private channel publish for `changed` and `typing`.
- **Garden:** `garden_private.social_candidates` reads connections and messages for rewards (`supabase/migrations/20261105010000_garden_social_rewards.sql:11`).
- **Location:** event picks use `location_private.usable` and the search-location refs.

### 5.2 Open questions (social, events, picks, dining)
1. **Production messaging schema:** is production on native UUID messaging (this chain; `product_versions = 'canonical-product-uuid-v1'`, `supabase/migrations/20261027000000_product_prerequisites.sql:2159`) or on the legacy bigint variant with UUID aliases (`social_private.conversations`, `read_states`)? The answer changes the data migration for conversations and messages. Check `deployment_private.product_versions` in production.
2. **Unreachable connection request:** C4 has no frontend caller. Keep it, or drop it from the contract?
3. **Block quarantine:** after unblock the UI shows `none` and offers "connect", but a request on the stale row returns 403 until someone calls DELETE. Is that intended?
4. **Dating request push:** the push comment says incoming dating requests are not announced (`supabase/migrations/20261104060100_push_accepted_and_match.sql:30-31`), yet `push_on_connection_request` fires on every connections insert, including Dating requests made through `request_dating_connection`.
5. **Group chats:** event_group conversations are readable but can never be sent to (`social_send` needs a direct peer) and cannot be created through the API. Is this dead code or future scope?
6. **Event picks interests:** `EventPoolSchema` allows ≤ 20 interests per person, while legacy profiles allow 30 (`legacy_discoverable`). Such users get 503.
7. **Dining:** `/api/dining` has no frontend caller in `src/`. Confirm whether it is still needed.
8. **Unused `after` cursor** in M3 (polling): the frontend doesn't use it. Keep it for compatibility?
9. **Body length units:** the API counts UTF-16 units, while the DB CHECK counts codepoints. They agree only because the UTF-16 count is always ≥ the codepoint count.

### 5.3 Open questions (event groups, listings, ingestion)
10. **Event-group ranking failure in production (§2.6):** is `scoring_enabled` true, and is a worker row registered? Count `jobs.failure_reason` values to see how often ranking fails. If ranking was never working, the rewrite can choose a new ranker freely (the local one counts shared interests, then availability overlap). If it was working, the ranker's output defines what proposals users have seen.
11. **Group queue semantics:** should the rewrite keep these behaviors? Each one changes contract-test expectations.
    - Spent permits strand ranked-but-unselected users.
    - Proposals are hidden but can be revived, rather than terminal.
    - Fingerprints cover the whole profile row.
    - Listings are claimed in UUID order instead of FIFO.
    - Proposals have no accept or decline step and create no chat.
12. **Unused routes:** L1–L4 (listing compatibility) have no frontend caller. Legacy meetup and company RPCs and tables are dead from the API's point of view (`event_company_*`, `get_events_with_interest`, `get_recommended_meetups`, `express_/withdraw_event_interest`, `messaging_ensure_event_conversation`). Drop them, or migrate their data?
13. **Listing deletes cascade into user data.** Ingestion retention deletes listings after they end: SB Engaged after end + 2 d, Ticketmaster after end/start + 7 d. That delete cascades to queue rows, proposals, notifications, links and `event_interests`. It also breaks old `/events/<id>` chat cards (E2 returns 404, which the UI handles). Is this intended?
14. **SB Engaged modes:** both environments run as producer. Is mirror/export still needed? It hardcodes the Supabase production URL.
15. **Ticketmaster:** it is not deployed. In scope or not? If it is in scope, it needs:
    - a fetch timeout;
    - a takedown denylist;
    - no purge in smoke mode;
    - purging of rows with a null start.
16. **Dining cron is paused everywhere.** Should the rewrite schedule it?
17. **Embeddings:** `user_interests.embedding` is computed synchronously in a trigger with a 2 s timeout, and failures are stored as null with no backfill. Matching quality depends on it. Should the rewrite move this to an async job with a backfill?
18. **Doc drift:** these docs no longer match the code.
    - `docs/events-backend.md` describes the `/company` routes, which are retired.
    - `docs/event-group-queue.md` says the worker is "not scheduled" and that polling runs every 30 s. In fact the worker runs every 2 minutes and the client polls every 3 s.
    - `docs/sbengaged-images.md` says sandbox is a mirror; it is now a producer.
    - `docs/api-routes-and-security.md:155` says the `event_company_*` functions are "Dropped"; they still exist.

---

## 6. Biggest rewrite risks

1. **Auth and realtime are Supabase-shaped on the client.**
   - The frontend gets its JWTs from `supabase.auth` and subscribes to `messaging:<uid>` through Supabase Realtime.
   - A backend without Supabase still has to verify those tokens and publish on those channels, unless the frontend changes.
2. **Event-group ranking is likely broken in production** (§2.6), and the group queue depends on dynamic sequences, global table locks and fingerprint semantics. Decide the intended behavior before contract-testing it.
3. **Data migration.**
   - `listings.id` (uuid) must keep its value: chat messages embed `/events/<uuid>`, and many cascading FKs point at it.
   - `connections.id` is referenced by `revoked_connections` and `relationship_modes`.
   - `requested_at` must round-trip at microsecond precision for cancellation.
   - Confirm whether production messaging uses native UUID tables or the legacy bigint alias store.
4. **Duplicated authorization rules.** These rules live in triggers and definer functions and must collapse into one service layer: discoverability, contact, blocks, revocation quarantine, and the allowance log. Any missed path (matchmaking friends/dating requests call `social_connection` too) changes visible behavior.
5. **Ingestion side effects.** Today these run on Supabase infrastructure: pg_cron, pg_net, Vault, pgsql-http, and hardcoded `*.supabase.co` URLs. Retention deletes also cascade into user consent data.
