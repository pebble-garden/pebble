# Pebble API

Hono + Postgres 17/PostGIS + pg-boss. The plan and the decisions behind it are in
[docs/REBUILD.md](../docs/REBUILD.md) and [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

This file is the working agreement for everyone who writes backend code. Follow it to the letter:
code from different authors has to read as if one person wrote it.

## Modules

The API is a set of modules, one folder each under `src/`. A module owns its tables, its routes
and its jobs.

| Module | Owns | Mounted at | Group |
| --- | --- | --- | --- |
| `account` | onboarding, the account summary, deleting the account | `/api/account` | 1 |
| `profile` | `profiles`, `profile_interests`, `profile_details`, `profile_customizations` | `/api/profile` (your own), `/api/profiles` (other people's) | 1 |
| `photos` | `photo_galleries`, `photos`, `photo_bytes` | `/api/photos` | 1 |
| `settings` | `settings` | `/api/settings` | 2 |
| `garden` | `garden_wallets`, `garden_ledger`, the catalog in `garden/catalog.ts` | `/api/garden` | 2 |
| `usage` | `usage_days`, `usage_presence` | `/api/usage` | 2 |
| `blocks` | `blocks` | `/api/blocks` | 3 |
| `reports` | `reports` | `/api/reports` | 3 |
| `locations` | `search_locations`, geocoding | `/api/locations` | M |
| `friends` | `friends_preferences`, Friends discovery, and the pool, cards and search-area claim Dating shares (`discovery.ts`, `search-area.ts`) | `/api/friends` | 4 |
| `dating` | `dating_profiles`, Dating discovery | `/api/dating` | 4 |
| `schedule` | `schedule_settings`, `availability_windows` | `/api/schedule` | 4 |
| `connections` | `connections`, `sent_connection_requests` | `/api/connections` | 5 |
| `conversations` | `conversations`, `conversation_participants`, `messages`, typing | `/api/conversations` | 5 |
| `events` | `events`, `event_sources`, `event_photo_lookups`, `ingestion_runs`, ingestion | `/api/events` | 6 |
| `event-picks` | event picks (no tables) | `/api/event-picks` | 6 |
| `push` | `push_devices`, `push_outbox`, the dispatcher | `/api/push` | 6 |

Shared by all of them, and owned by none:

| Folder | What it is |
| --- | --- |
| `src/rules/` | the rules more than one module must apply the same way (see [Shared rules](#shared-rules)) |
| `src/db/` | database handles, column builders, locks, migrations |
| `src/http/` | errors, validation, rate limits, body limits, revisions, idempotency, pagination |
| `src/jobs/` | scheduled and queued jobs |
| `src/auth/`, `src/realtime/`, `src/mail/` | sign-in, live updates, mail |
| `../shared/` | the zod contracts the frontend and the backend both import |

### The files of a module

| File | Holds | May import |
| --- | --- | --- |
| `schema.ts` | the module's tables | `db/columns.ts`, other modules' `schema.ts` for foreign keys |
| `service.ts` | the logic: plain functions that take what they need as arguments | anything but `routes.ts` |
| `routes.ts` | the HTTP layer: checks the session, validates input, calls the service, shapes the answer | its `service.ts`, `http/`, `auth/middleware.ts`, `shared/` |
| `jobs.ts` | the module's scheduled and queued jobs | its `service.ts`, `jobs/runner.ts` |

A large module may split `service.ts` into several files next to it. A module with no tables has
no `schema.ts`; when it gains one, it adds the file and one export line in `src/db/schema.ts`.
`routes.ts` and `jobs.ts` already exist for every module, are already wired into `src/app.ts` and
`src/jobs/registry.ts`, and export `<module>Routes()` and `<module>Jobs()`. So a module's author
edits only:

- files inside `src/<module>/`,
- the module's own contracts in `shared/`,
- the module's own tests: `test/<module>.test.ts`, or files under `test/<module>/`.

### Seams between modules

- **A module never writes another module's tables.** When it needs something done that another
  module owns, it calls a function that module exports from its `service.ts`, passing its own
  `tx` so both changes commit together.
- **Reading across modules is fine** in a query that joins: import the other module's `schema.ts`.
  When the read has a rule attached (may this viewer see that person?), use the rule from
  `src/rules/` instead of writing the condition again.
- **`src/rules/` is the one place that writes across modules**, and only for transitions that
  several modules trigger: requesting, accepting and revoking a connection.
- **Most per-user rows are created by the first save, not at onboarding.** `settings`,
  `profile_details`, `profile_customizations`, `photo_galleries`, `garden_wallets`,
  `schedule_settings`, `friends_preferences`, `dating_profiles` and `usage_presence` may all be
  absent for a user; the absent row means the column defaults and revision 0. Only `profiles` is
  written by onboarding. This is why onboarding needs nothing from other modules.

### A module, start to finish

A made-up `notes` module: one note per user, saved whole.

```ts
// shared/notes.ts: the contract, imported by the frontend client and by routes.ts
import { z } from 'zod'
import { RevisionSchema, TimestampSchema } from './api.js'

export const NoteSchema = z.object({ revision: RevisionSchema, text: z.string().max(2000), updatedAt: TimestampSchema.nullable() })
export const SaveNoteSchema = z.object({ expectedRevision: RevisionSchema, text: z.string().max(2000) }).strict()
export type SaveNote = z.infer<typeof SaveNoteSchema>
```

```ts
// src/notes/schema.ts
import { sql } from 'drizzle-orm'
import { check, pgTable, text } from 'drizzle-orm/pg-core'
import { revision, updatedAt, userRef } from '../db/columns.js'

// The note a user keeps for themselves. The row exists from the first save.
export const notes = pgTable('notes', {
  userId: userRef().primaryKey(),
  revision: revision(),
  text: text('text').notNull().default(''),
  updatedAt: updatedAt(),
}, table => [
  check('notes_text_check', sql`char_length(${table.text}) <= 2000`),
])
```

```ts
// src/notes/service.ts
import { eq, sql } from 'drizzle-orm'
import type { SaveNote } from '../../../shared/notes.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { checkRevision } from '../http/revision.js'
import { notes } from './schema.js'

export async function getNote(db: Queryable, userId: string) {
  const [row] = await db.select().from(notes).where(eq(notes.userId, userId))
  return { revision: row?.revision ?? 0, text: row?.text ?? '', updatedAt: row?.updatedAt ?? null }
}

export function saveNote({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SaveNote) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    checkRevision((await getNote(tx, userId)).revision, input.expectedRevision)
    await tx.insert(notes).values({ userId, revision: 1, text: input.text }).onConflictDoUpdate({
      target: notes.userId,
      set: { text: input.text, revision: sql`${notes.revision} + 1`, updatedAt: sql`now()` },
    })
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getNote(tx, userId)
  })
}
```

```ts
// src/notes/routes.ts
import { Hono } from 'hono'
import { SaveNoteSchema } from '../../../shared/notes.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { getNote, saveNote } from './service.js'

/** Mounted at `/api/notes`. */
export function notesRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => c.json(await getNote(c.var.deps.db, c.var.user.id)))
  app.put('/', rateLimit({ name: 'notes.save', max: 30, windowSeconds: 60 }), async c =>
    c.json(await saveNote(c.var.deps, c.var.user.id, await body(c, SaveNoteSchema))))

  return app
}
```

```ts
// test/notes.test.ts
import { describe, expect, it } from 'vitest'
import { createHarness } from './harness.js'

const h = createHarness()

describe('PUT /api/notes', () => {
  it('saves the note and moves the revision on', async () => {
    const { token } = await h.user()
    const saved = await h.request('PUT', '/api/notes', { token, body: { expectedRevision: 0, text: 'milk' } })
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({ revision: 1, text: 'milk' })
  })

  it('refuses a save made against an older revision', async () => {
    const { token } = await h.user()
    await h.request('PUT', '/api/notes', { token, body: { expectedRevision: 0, text: 'milk' } })
    const stale = await h.request('PUT', '/api/notes', { token, body: { expectedRevision: 0, text: 'eggs' } })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
  })
})
```

What the example shows, and every module does the same way:

- The route does no logic and the service knows nothing of HTTP beyond throwing an `ApiError`.
- A service function takes what it needs as arguments: a `Queryable` when it only reads, the
  pieces of `Deps` it uses when it does more. It never imports a global.
- The signed-in user's id comes from `c.var.user.id`, never from the request.
- Every refusal is tested as well as every success.

## API conventions

**Paths.** Lower case, words joined by hyphens. A collection is plural (`/api/blocks`); one member
is the collection plus its id (`/api/blocks/:userId`); a thing each user has exactly one of is
singular (`/api/settings`, `/api/profile`, `/api/garden`). A route acts on the signed-in user
unless its path names someone else: `/api/profile` is yours, `/api/profiles/:userId` is theirs.
Path parameters are named for what they hold: `:userId`, `:conversationId`, `:photoId`.

**Methods.**

| Method | Use | Answers |
| --- | --- | --- |
| `GET` | read; never changes anything | `200` with a body |
| `PUT` | save the whole of a thing the path names, creating it if absent | `200` with the saved thing |
| `PATCH` | change some fields of a thing | `200` with the changed thing |
| `POST` | add to a collection, or run a command (`/api/dating/requests/:userId`) | `201` with the new thing, `200` with the result of a command, or `204` |
| `DELETE` | remove; succeeds when it is already gone | `204` |

`204` means done with nothing to say: `return c.body(null, 204)`. Every other success is a JSON
object, never a bare array or string.

**JSON.** camelCase keys in both directions. Request objects are validated with a `.strict()` zod
schema from `shared/`, so an unknown key is a 400. An absent optional value is `null` in
responses, not a missing key.

**Values on the wire** (zod pieces in [`shared/api.ts`](../shared/api.ts)):

| Value | On the wire | Schema | In the backend |
| --- | --- | --- | --- |
| uuid id (user, conversation, message, photo, event, report) | lower-case string | `UuidSchema` | `string` |
| bigint id (connection, interest, availability window) | decimal string | `BigintIdSchema` | `number`; send `String(id)` |
| counter (`revision`, `seq`, a count) | number | `RevisionSchema` or `z.number().int()` | `number` |
| instant | ISO 8601, UTC, milliseconds: `2026-01-02T03:04:05.678Z` | `TimestampSchema` | `Date`; `c.json` writes it |
| calendar day (a birthdate) | `YYYY-MM-DD` | `DateSchema` | `string` |
| another person in a list or on a card | `{ id, displayName, photoId }` | `PersonSchema` | `visibleName`, `visiblePhotoId` in `rules/audience.ts` |

Timestamps are stored to the millisecond (`timestamptz()` in `db/columns.ts`), so a value a client
sends back equals the stored one.

**Lists.** A list that can grow answers `{ items, nextCursor }` (`pageSchema(Item)`) and takes
`?cursor=&limit=` (`PageQuerySchema`; limit 1 to 100). `nextCursor` is null on the last page. Order
by something unique, ask for `limit + 1` rows, and let `http/pagination.ts` do the rest:

```ts
const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
const after = cursor ? decodeCursor(cursor, z.object({ seq: z.number().int() })) : null
const rows = await listMessages(db, conversationId, after?.seq ?? null, limit + 1)   // newest first
return c.json(pageOf(rows, limit, row => ({ seq: row.seq })))
```

A cursor is opaque to clients. One this API did not issue is `400 invalid_cursor`.

**Errors.** Every failure has the body `{ error: { code, message, details? } }` (`ErrorResponseSchema`).
`code` is stable snake_case the app may branch on; `message` is a sentence safe to show the user.
Throw them with the helpers in `http/errors.ts`; never build the body by hand, and never answer an
error with `c.json`.

| Status | Code | Meaning | Thrown by |
| --- | --- | --- | --- |
| 400 | `invalid_json` | the body is not JSON | `body()` |
| 400 | `invalid_request` | the body, query or a path parameter fails its schema; `details` lists `{ path, message }` | `body()`, `query()`, `param()` |
| 400 | `invalid_cursor` | a cursor this API did not issue | `decodeCursor()` |
| 400 | `invalid_target` | the action cannot be aimed at yourself | `rules/connections.ts`, `blocks`, `reports`, `connections` |
| 400 | `invalid_username` | a new username breaks the rule in `shared/username.ts` | `profile` |
| 400 | `underage` | onboarding with the birthdate of someone under 18 | `profile` |
| 400 | `interest_not_saved` | ordering an interest the profile does not have | `profile` |
| 400 | `garden_item_not_owned` | showing a Garden item the user has not placed | `profile` |
| 400 | `unsupported_photo` | an upload that is not a still JPEG, PNG or WebP of at most 5 MiB | `photos` |
| 400 | `photo_unreadable` | an upload that cannot be decoded or is too large once processed | `photos` |
| 400 | `invalid_position` | a gallery position the photo cannot move to | `photos` |
| 400 | `no_named_area` | a pin with no city or neighborhood near it | `locations` |
| 400 | `outside_united_states` | an area outside the United States | `locations` |
| 400 | `search_area_unavailable` | preferences that name an area which is not the user's, not of that mode or not usable | `friends`, `dating` |
| 400 | `identity_change_keeps_targets` | a new gender or sexuality saved with the old choice of who to meet | `dating` |
| 400 | `invalid_time_zone` | a time zone that is not an IANA zone | `schedule` |
| 400 | `overlapping_windows` | free times on one day that overlap | `schedule` |
| 400 | `invalid_read_position` | a read position with no message | `conversations` |
| 401 | `unauthenticated` | no live session, also when the account was deleted while the request ran | `requireUser`, `app.ts` |
| 403 | `origin_not_allowed` | a write from a page of another origin | `app.ts` |
| 403 | `connection_unavailable` | these two people may not connect | `rules/connections.ts` |
| 403 | `not_onboarded` | saving a profile before onboarding | `profile` |
| 403 | `garden_unavailable` | the Garden before onboarding or under 18 | `garden` |
| 403 | `location_setting_off` | a device-assisted area while the location setting is off | `locations` |
| 403 | `not_admin` | the usage dashboard for someone not in `DASHBOARD_ADMIN_USER_IDS` | `usage` |
| 404 | `not_found` | no such route or thing, or one the viewer may not see | `notFound()` |
| 409 | `revision_conflict` | the thing changed since the client read it; `details.revision` is current | `checkRevision()` |
| 409 | `request_conflict` | a request id used again for a different request | `requestConflict()` |
| 409 | `connection_mode_conflict` | the pair already has a connection that began in the other mode | `rules/connections.ts` |
| 409 | `no_incoming_request` | there is no request to accept | `rules/connections.ts` |
| 409 | `request_already_accepted` | declining or cancelling a request that was accepted meanwhile | `connections` |
| 409 | `username_taken` | someone else has the username, in any case | `profile` |
| 409 | `birthdate_locked` | onboarding again with another birthdate | `profile` |
| 409 | `gallery_full` | a fifth photo | `photos` |
| 409 | `friends_setup_required` | Friends asked for something before the user takes part | `friends` |
| 409 | `dating_setup_required` | Dating asked for something before the user takes part | `dating` |
| 409 | `dating_enabled` | removing what Dating needs while it is on | `dating` |
| 409 | `insufficient_balance`, `item_unavailable`, `reward_unavailable`, `nothing_to_undo`, `balance_limit` | a Garden command that cannot run now | `garden` |
| 413 | `payload_too_large` | the body is over the route's limit | `limitBody` |
| 429 | `rate_limited` | too many requests; `details.retryAfterSeconds` and a `Retry-After` header | `rateLimit()`, `hit()` |
| 429 | `request_limit` | no connection requests left today; `details` is the allowance | `rules/connections.ts` |
| 429 | `report_limit` | too many reports; `details.availableAt` and a `Retry-After` header | `reports` |
| 429 | `location_limit` | too many new search areas; `details.retryAfterSeconds` and a `Retry-After` header | `locations` |
| 500 | `internal_error` | anything not thrown as an `ApiError` | `app.ts` |
| 503 | `geocoder_unavailable` | Photon failed | `locations` |
| 503 | `photos_busy` | every photo-processing slot is taken | `photos` |

A module adds codes of its own for its own refusals (`conflict('username_taken', …)`), named for
what is wrong rather than for the route, and adds them to this table. Two rules keep them consistent:

- **Something the viewer may not see answers `404 not_found`**, exactly as if it did not exist: a
  blocked person's profile, someone else's conversation. `403` is for a thing the viewer knows
  about but may not do.
- **Checks run in this order:** session (`401`), rate limit (`429`), shape of the request (`400`),
  then the rules.

### Event directory

`GET /api/events?q=music+friday&category=Arts&category=Music&startDate=2027-03-01&endDate=2027-03-31&includeTotal=true`

- Every word in `q` must match a literal substring, ignoring case, in the title, venue, address, city, category, description or campus-local date (weekday, month name, day or year). Send up to 12 words and 120 characters.
- Repeat `category` up to 20 times to match any selected category exactly. The response still lists all available categories.
- Either date bound can stand alone. Both include the whole day of the event's start in America/New_York.
- With `includeTotal=true`, `total` counts all matching listings before applying the cursor. Keep the same filters when requesting subsequent pages. Each request reads a fresh snapshot.

## Shared mechanisms

### Request bodies

`app.ts` refuses any body over 64 KiB with `413 payload_too_large`, before it is read. A route that
takes more says how much, and only that route is affected:

```ts
import { largerBody } from '../http/body-limit.js'

app.put('/:position', requireUser, largerBody(12 * 1024 * 1024), handler)
```

A module's router must not set its own `onError`; the limit is found through the router's handlers.

### Rate limits

`rateLimit(limit)` from `http/rate-limit.ts` is route middleware over fixed windows kept in
Postgres, so a limit holds across instances:

```ts
const sends: Limit = { name: 'conversations.send', max: 30, windowSeconds: 60 }

app.post('/:conversationId/messages', requireUser, rateLimit(sends), handler)   // per signed-in user
app.get('/summary', rateLimit({ name: 'usage.summary', max: 60, windowSeconds: 60 }, 'ip'), handler)   // per client address
```

`name` is `<module>.<what>` and unique. `'user'` (the default) goes after `requireUser`. Inside a
service, `hit(db, limit, key)` counts against any key and throws the same 429. A limit that is a
product rule about rows (ten connection requests a day, five reports an hour) is not a rate limit:
count the rows.

### Revisions

Everything a user edits in place carries `revision`, a counter that is 0 before the first save and
goes up by one with each successful write (`revision()` in `db/columns.ts`). A read returns it. A
write sends the value it read as `expectedRevision`; `checkRevision(current, expected)` from
`http/revision.ts` answers `409 revision_conflict` with `details: { revision: current }` when they
differ, and the client reloads. Read `current` under the lock that serializes the write (see the
example above), and count a missing row as revision 0.

### Idempotent requests

A request that must not happen twice when a client retries carries `requestId`, a uuid the client
makes up (`RequestIdSchema`). Sending the same request again with the same id changes nothing and
answers as the first time; the same id with a different request is `409 request_conflict`. A
replay is answered before any quota is counted.

Where the id is kept depends on what the request does:

- **It creates a row: the row carries the id**, under a unique index with its owner.
  `messages.client_request_id`, `reports.request_id` and `search_locations.request_id` work this
  way. Insert with `onConflictDoNothing()`; when nothing was inserted, load the existing row,
  compare it with the request, and return it or throw `requestConflict()`.
- **It creates no row of its own** (a Garden command, a change to the photo gallery): record it
  with `claimRequest` from `http/idempotency.ts`, in the transaction that applies it:

  ```ts
  const outcome = await claimRequest(tx, { userId, scope: 'garden', requestId, command })
  if (outcome === 'new') await apply(tx, userId, command)
  return current(tx, userId)   // the same answer for a replay
  ```

  `scope` is the module's name. `command` is everything that makes the request what it is, without
  the id. Records are deleted after 30 days.

### Locks

Two things can go wrong when requests race: both pass a check that only one should, or two
transactions wait for each other forever. `db/locks.ts` deals with both.

- `lockPair(tx, a, b)` serializes everything that decides something about two people: requesting,
  accepting, blocking, unblocking, disconnecting.
- `lockUsers(tx, ...userIds)` serializes work on each user: counting against a quota, changing a
  row that may not exist yet.

Both last until the transaction ends, and asking for a lock already held costs nothing. The order
is fixed, and the helpers throw at once when it is broken, so a mistake shows up in a test rather
than as a deadlock in production:

1. `lockPair` first, at most one pair per transaction.
2. Then `lockUsers`, naming every user the transaction will lock in its first call.
3. Then row locks (`.for('update')`), each table's rows in primary-key order, and writes.

Read what a decision depends on after taking the lock, not before. A function that takes these
locks says so in its comment, and its callers call it before they lock rows or write.

### Queued jobs

Work that should not hold up a request, or that must be retried until it succeeds, is a queued
job. A module declares the job and what runs it in its `jobs.ts`:

```ts
import { z } from 'zod'
import type { Deps } from '../context.js'
import { handle, queuedJob, type ModuleJobs } from '../jobs/runner.js'
import { mailNote, purgeEmptyNotes } from './service.js'

export const mailNoteCopy = queuedJob('notes-mail-copy', z.object({ userId: z.string() }))

export function notesJobs(deps: Deps): ModuleJobs {
  return {
    queued: [handle(mailNoteCopy, ({ userId }) => mailNote(deps, userId))],
    scheduled: [{ name: 'notes-purge', cron: '23 4 * * *', run: () => purgeEmptyNotes(deps) }],
  }
}
```

and queues it from a service, inside the transaction that made the work necessary:

```ts
await deps.jobs.enqueue(tx, mailNoteCopy, { userId })
```

- The job is stored with the transaction's other writes: it runs if and only if the transaction
  commits. Passing `db` instead of a `tx` queues it at once.
- A handler that throws is retried up to five times, a few seconds apart at first and then
  doubling. Write handlers so that running one twice does no harm.
- `{ delaySeconds }` as the fourth argument of `enqueue` holds the job back.
- Job names are `<module>-<what>`, in hyphens, and unique across the API.
- A scheduled job runs on one instance per tick; its `cron` is five fields in UTC.
- In tests nothing runs by itself: `await h.jobs.drain()` runs every job that is ready, and the
  jobs those queue, and returns `{ processed, failed }`. Scheduled jobs never fire in tests; call
  the function they run.

### Push notifications

To tell a user's phone that something happened, call `notifyUser` from `push/outbox.ts` in the
transaction that made it happen:

```ts
await notifyUser(tx, recipientId, senderId, { kind: 'message', conversationId })
```

The kinds are `message`, `connection_request` and `connection_accepted`. Nothing is queued when the
recipient has no device, when either of the two has blocked the other, or while a notification of
the same kind about the same thing is still waiting. The push module's dispatcher sends what is
queued; no other module talks to the push service. The rules in `rules/connections.ts` already
notify for requests and accepts.

### Live updates

`realtime.publish(tx, userIds, { event: 'changed' })` tells those users' open apps to refetch.
Publish in the transaction that made the change, to everyone whose screen it changes; it is
delivered only if the transaction commits. The events are `RealtimeEventSchema` in
`shared/realtime.ts` (`changed`, and `typing` with its data); `publish` takes no other, and the
socket would drop one. The rules in `rules/connections.ts` already publish for requests and accepts.

## Shared rules

`src/rules/` holds every rule that more than one module applies. A module never writes one of
these conditions itself: it imports it. Each rule has two forms that cannot disagree, because the
second runs the first:

- a **condition** (a Drizzle `SQL` fragment) for a query that filters or projects many rows. Its
  arguments are user ids or columns: `friendsPairAllowed(viewerId, profiles.userId)`;
- a **check** for one user or one pair: `await isFriendsPairAllowed(db, a, b)`.

| File | Rule | Condition | Check |
| --- | --- | --- | --- |
| `age.ts` | 18 or over today on campus (America/New_York) | `adult(birthdate)`, `ageOf(birthdate)`, `userIsAdult(user)` | `isAdult`, `isAdultBirthdate` for a birthdate not yet stored |
| `blocks.ts` | a block in either direction cuts two people off | `blocked(a, b)`, `notBlocked(a, b)` | `isBlocked` |
| `distance.ts` | the one way distance is computed: PostGIS, in miles | `milesBetween(a, b)`, `withinMiles(a, b, miles)`, `pointValue(point)` | `distanceMiles` |
| `location.ts` | a user's usable search area for a mode | `hasSearchArea(mode, user)`, `searchPoint(mode, user)`, `usableLocation(mode, user)`, `locationSettingOn(user)` | `searchArea` |
| `discovery.ts` | onboarded; admitted to discovery; profile ready; discoverable | `onboarded`, `inGoodStanding`, `discoveryAllowed`, `profileReady`, `friendsDiscoveryOn`, `datingDiscoveryOn`, `discoverable` | `isOnboarded`, `isDiscoveryAllowed`, `isProfileReady`, `isDiscoverable` |
| `friends.ts` | who takes part in Friends, and which pairs it may show | `friendsEligible(user)`, `friendsPairAllowed(a, b)` | `isFriendsEligible`, `isFriendsPairAllowed` |
| `dating.ts` | who is eligible for Dating, and which pairs it may show | `datingEligible(user)`, `datingPairAllowed(a, b)` | `isDatingEligible`, `isDatingPairAllowed` |
| `connections.ts` | whether two people are in contact; the state of their connection | `contactAllowed(a, b)`, `requestPending(a, b)`, `liveConnection` | `isContactAllowed`, `connectionState`, `requestAllowance` |
| `audience.ts` | who may see a person's name, profile and photos: themself, contacts, the other side of a waiting request, and whoever Friends or Dating may show them to | `profileAudience(viewer, person)`, `visibleName`, `visiblePhotoId` | `mayViewProfile` |

A listing that shows people to a viewer therefore reads like this:

```ts
const candidates = await db.select({ id: profiles.userId, miles: milesBetween(searchPoint('friends', viewerId), searchPoint('friends', profiles.userId)) })
  .from(profiles)
  .where(and(ne(profiles.userId, viewerId), friendsPairAllowed(viewerId, profiles.userId)))
```

Three transitions are shared too, because several modules trigger them. They take an open
transaction, lock what they need, write, notify and publish, and throw the errors listed above:

| Function | Called by | Does |
| --- | --- | --- |
| `requestConnection(deps, tx, { actorId, targetId, mode })` | Friends and Dating, when someone asks to connect | applies the mode's pair rule and the daily limit; leaves a request, or connects the two at once if the other had already asked |
| `acceptConnection(deps, tx, { actorId, otherId })` | connections, when someone accepts an incoming request | connects the two and opens their conversation |
| `revokeContact(tx, a, b)` | blocks, in the transaction that places a block | ends the pair's request or connection for good |

What the rules settle, so that no module settles it again:

- **A block** hides each of the two from the other everywhere and ends their connection. Unblocking
  lifts the hiding and does not bring the connection back; either may send a new request, which
  starts it over. Declining, cancelling and disconnecting act only on a connection that
  `liveConnection` still shows, so a blocked person cannot remove anything.
- **Contact** (messages, typing, read receipts, event picks, Garden rewards for connecting) needs
  `contactAllowed`. A conversation is listed and readable only while it holds; its rows stay, and
  come back if the two connect again.
- **A waiting request** is listed, and shows the other person's name, only while both are
  `discoverable`.
- **Age** is always judged on the campus date. There is no other 18+ check.
- **Dating profiles** store who their owner wants to meet in two columns that
  `datingTargetColumns(profile)` computes; every save of a Dating profile writes them.

## Database

Drizzle ORM on node-postgres. **The Drizzle schema is the only description of the tables**: the
types come from it and so do the migrations. Everything lives in the `public` schema, and there are
no SQL functions, triggers or views: logic is TypeScript, and the database keeps what must never be
false (foreign keys, unique indexes, checks).

- A module declares its tables in `src/<module>/schema.ts`: plural snake_case table names,
  snake_case column names written out, and a comment on every table and on every column whose name
  does not say it all.
- `src/db/columns.ts` has the builders for the columns every table shares. Use them rather than
  spelling the column out:

  | Builder | Column |
  | --- | --- |
  | `userRef()` / `userRef('blocker_id')` | `uuid not null references users on delete cascade` |
  | `createdAt()`, `updatedAt()` | `timestamptz(3) not null default now()`; every update sets ``updatedAt: sql`now()` `` |
  | `timestamptz('sent_at')` | any other instant, stored to the millisecond |
  | `revision()` | the optimistic-concurrency counter |
  | `geographyPoint('location')` | a place, read and written as `{ latitude, longitude }` |

- `src/db/schema.ts` re-exports every module's schema. A new module adds one line there.
- `src/db/index.ts` exports the handles: `Db` (the pool), `Tx` (an open transaction) and
  `Queryable` (either). A function that only runs queries takes a `Queryable`, so callers decide
  whether it joins their transaction.
- Every table that belongs to a user references `users.id` with `onDelete: 'cascade'`, so deleting
  an account deletes its data. The one exception is `reports`, which outlives both accounts; a new
  exception needs its reason written in the schema.
- Ids are `uuid` where clients hold them and `bigint` identity where only the database does.
- An index exists for a query that needs it, and its comment names the query.
- Reference data that only changes with the code (the Garden catalog, lists of allowed values) is
  a constant in the module, not a table.

### Places and distance

A location is a `geographyPoint` column: the `geography_point` domain over PostGIS
`geography(Point, 4326)`, which migration `0001_postgis.sql` creates. Give it a GiST index
(`index('…').using('gist', table.location)`) when rows are searched by distance. Distances come
from `rules/distance.ts` and nowhere else: no haversine in TypeScript, no arithmetic on latitudes.

### Changing the schema

```sh
pnpm --filter @pebble/backend db:generate --name add_profiles   # after editing a schema.ts
pnpm --filter @pebble/backend db:check                          # what CI runs; needs no database
```

`db:generate` writes `migrations/NNNN_<name>.sql` and updates drizzle-kit's bookkeeping in
`migrations/meta/`. Read the SQL, then commit the SQL and `meta/` together. Never edit `meta/` by
hand and never add a `.sql` file by hand: `db:check` fails when the files, the journal and the
schema disagree.

Two rules:

1. **drizzle-kit never runs interactively.** Use the package scripts, which never let it prompt.
   `drizzle-kit push` is not part of the workflow: a database changes only through a committed
   migration.
2. **What drizzle-kit would have to ask about, you write by hand.** A rename looks to it like a
   drop plus an add, so `db:generate` and `db:check` stop and tell you to use `db:custom`.

`db:custom` starts a hand-written migration:

```sh
pnpm --filter @pebble/backend db:custom --name enable_postgis
```

It creates an empty `migrations/NNNN_<name>.sql` for you to fill in. Use it for:

- **Data migrations and whatever drizzle-kit cannot express** (extensions, PostGIS, custom
  indexes). Leave the schema as it is, run `db:custom`, write the SQL. For an extension, do this
  *before* adding the columns that need it, so the extension's migration sorts first.
- **Renames.** Rename in the schema first, then run `db:custom`: it records the schema as the
  state after the migration, and you write the SQL that gets there
  (`alter table "x" rename column "a" to "b";`). Nothing compares that SQL with the schema for
  you, so run the tests that use the table.

`db:custom` refuses to run while the schema has changes that `db:generate` can write: generate
those first.

Migrations form one chain, so two branches that each added one conflict in `migrations/meta/`.
When merging, take the other branch's `migrations/meta/` as it is, delete the `.sql` files that
only your branch added, and run `db:generate` again. Re-create a hand-written one with `db:custom`
and paste its SQL back. Name a module's migration after the module (`--name photos_captions`), and
change only your own module's tables in it.

`docs/DATA-MIGRATION.md` maps the old database onto these tables for the import at cutover. When
you add, rename or drop a column that holds users' data, update the table's section there: where
the value comes from, or that it starts at its default.

### How migrations are applied

`src/db/migrate.ts` applies `migrations/*.sql` in name order, when the server starts and from
`pnpm --filter @pebble/backend migrate`. Each file runs in its own transaction and is recorded in
`schema_migrations`; an advisory lock keeps two instances from migrating at once. Generated files
separate statements with `--> statement-breakpoint`; hand-written files do not need it.

Nothing is deployed yet, so a migration that has not been merged may still be deleted and
generated again. Once it has run anywhere that matters, add a new one instead.

`0001_postgis.sql` runs `create extension if not exists postgis`, which needs a superuser. Where
the API's database role is not one, a superuser creates the extension in the database once
beforehand, and the statement then does nothing.

### Queries

Use the query builder, with tables and operators imported by name:

```ts
import { and, eq, sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { users } from '../auth/schema.js'

export async function findUser(db: Queryable, id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id))
  return user   // undefined when there is no such row
}
```

- **Transactions:** `await db.transaction(async tx => { … })`. Throwing rolls back. Inside one,
  use `tx` for every query; a query on `db` runs outside it. Calling `.transaction()` on a `Tx`
  opens a savepoint, so a function may do so without knowing whether its caller already has one.
- **Row locks:** `.for('update')` or `.for('share')` at the end of a select, inside a
  transaction. `{ skipLocked: true }` and `{ noWait: true }` are options.
- **Advisory locks:** `lockPair` and `lockUsers` from `db/locks.ts`, and no others
  (see [Locks](#locks)).
- **Database time and expressions:** `sql` fragments work wherever a value does, for example
  ``.set({ updatedAt: sql`now()` })``. Interpolated values become parameters; interpolated
  columns and tables become quoted identifiers.
- **Raw SQL** when the builder cannot say it (PostGIS, window functions, `on conflict` with
  expressions): ``const { rows } = await db.execute<{ id: string, n: number }>(sql`select ${users.id} as id, count(*)::int as n from ${users} group by 1`)``.
  The row type is your claim, not checked. `bigint` and `count(*)` arrive as strings unless you
  cast them (`::int`).
- **A table under a second name** (a self-join, or a subquery on the table the outer query is
  on): `const other = alias(profiles, 'other')` from `drizzle-orm/pg-core`. In the builder,
  `.from(other)` is enough. In a raw fragment the alias renders as its name only, so introduce it
  yourself: ``sql`exists (select 1 from ${profiles} as ${other} where ${other.userId} = …)` ``.
- **Realtime:** `realtime.publish(tx, userIds, event)` inside the transaction that made the
  change; it is delivered only if that transaction commits.

## Auth

[Better Auth](https://better-auth.com) serves every route under `/api/auth`: email and password
with a required confirmation, password reset, email change, Google sign-in and sessions.
`src/auth/auth.ts` is all of its configuration, `src/auth/native-google.ts` adds Google sign-in for
the Android app, and `src/auth/routes.ts` mounts it behind our rate limits. Its four tables (`users`, `sessions`, `accounts`, `verifications`) are declared in
`src/auth/schema.ts` and migrated like every other table; it never changes the database itself.

- **In a feature,** put `requireUser` (`src/auth/middleware.ts`) in front of the route and read
  `c.var.user`, which is `{ id, sessionId }`. Without a live session the request ends with the
  standard 401. A feature needs nothing else from auth except the `users` table for its foreign
  keys and `deleteUser` (`src/auth/store.ts`) to remove an account.
- **A session** is a row in `sessions`. The web app carries it as an HttpOnly cookie, because
  the API is served from the app's origin. The native app calls from another origin, so it
  keeps the token from the `set-auth-token` response header and sends it as
  `Authorization: Bearer`. A session lasts 30 days from the last time the client fetched it
  from `/api/auth/get-session`; `requireUser` and the realtime socket read it without
  extending it.
- **Because a cookie is enough to authenticate,** `src/app.ts` refuses any write whose `Origin`
  header is not the app's or one of `CORS_ORIGINS`. Keep state changes out of `GET` routes.
- **A ban** is a time in `users.banned_until`. Until then the user cannot sign in, and the
  sessions they have stop working everywhere, sockets included.
- **Google in the Android app** runs the web flow in a Custom Tab with the same OAuth client.
  The browser returns to the app's URL scheme (`garden.pebble.android`, or `.dev` for the
  sandbox build) with a code that lives a minute, is single use and stands for one session; the
  app trades it, with the PKCE-style verifier only it holds, at `POST /api/auth/native/google/exchange`
  for its bearer token. The browser never keeps the session.
- **Mail links** point at pages of the web app, which then call the API (see `appLink` in
  `auth.ts`). No address gets more than five auth mails an hour.
- **The property names** in `src/auth/schema.ts` are Better Auth's field names. Column names,
  indexes and constraints are ours to change; a renamed property breaks its queries. After
  upgrading Better Auth, run the tests: it checks on the first request that the schema has the
  fields it needs.

## Tests

`pnpm test:backend` creates one database per checkout on the Postgres in `TEST_DATABASE_ADMIN_URL`
(default `postgres://pebble:pebble@127.0.0.1:54329/pebble`), applies the migrations, and truncates
every table in the schema before each test. `createHarness()` in `test/harness.ts` gives a test
file its app, database handle, captured mail and signed-in users: `await h.user()` returns
`{ id, email, token }` for a confirmed user, and `h.request(method, path, { token, body })` calls
the API as that user. `h.deps` is what the app runs with, `h.jobs.drain()` runs queued jobs, and
`h.geocoder` answers place lookups with what a test puts in it.

Tests run against the real database, through HTTP wherever a route exists, and cover the refusals
of a rule as well as what it allows. `createFixtures(h)` in `test/fixtures.ts` builds the states
most tests start from:

| Fixture | Gives |
| --- | --- |
| `f.onboarded()` | a user with a complete profile: name, adult birthdate, an interest, a primary photo |
| `f.friend()`, `f.dater()` | an onboarded user who takes part in Friends, or in Dating, with a search area on campus |
| `f.inFriends(user)`, `f.inDating(user)` | the same for a user who exists; one user can take part in both |
| `f.searchLocation(user, mode)` | a search area that no preferences point at yet |
| `f.saveSettings(user, { … })` | saved settings; a user without them has the defaults |
| `f.request(from, to)` | a request waiting for an answer |
| `f.connect(a, b)` | an accepted connection with its conversation; returns the conversation id |
| `f.conversation(a, b, [{ from, body }])` | the same with messages in it |
| `f.block(blocker, blocked)` | a block, with the connection revoked as placing one does |
| `f.photo(user, position)`, `f.device(user)`, `f.ban(user)` | another photo, a push device, a ban |

`turns(age, inDays)` gives the birthdate of someone who turns `age` in `inDays` days, `CAMPUS` is
where fixtures put people, and `milesNorth(point, miles)` puts someone a known distance away.
Fixtures write rows directly. Add one to `test/fixtures.ts` only when several modules' tests need
the state; a state that only your module's tests need is a helper in your own test file.

## Tools

Scripts under `tools/` run once against a whole database; they are not part of the API and
keep no business rules of their own: the importer copies rows by the mapping, and the seed acts
through the services.

- `pnpm --filter @pebble/backend import:legacy --from <old url> --to <new url>` imports the old
  Supabase database into a migrated, empty one in one transaction, checks the result and prints
  a report per table. What becomes what is in [docs/DATA-MIGRATION.md](../docs/DATA-MIGRATION.md),
  which also says how to run it. Its tests (`test/legacy-import`) build a small database with the
  old schema (`test/legacy-import/old-schema.sql`) next to the test database.
- `pnpm --filter @pebble/backend seed:dev` fills an empty dev database (`DATABASE_URL` from
  `../.env`) with made-up people through the services; see the root README.
