# Data migration

Where every table of the old Supabase database goes in the new schema
(`backend/src/*/schema.ts`), and where every new column comes from. It is the reference for the
cutover importer (PEB-40). It is a mapping: it says what becomes what, not how or in which order
to run the import.

## Running the import

```sh
pnpm --filter @pebble/backend migrate              # with DATABASE_URL set to the new database
pnpm --filter @pebble/backend import:legacy --from <old database url> --to <new database url>
```

The importer is `backend/tools/legacy-import`. It reads the old database in one read-only,
repeatable-read transaction, so it sees one moment and changes nothing there. It refuses a new
database with a migration not yet applied or a row in any table, and writes everything in one
transaction. Before committing it checks the result against the old data: rows per table and
per user, each Garden wallet's balance and ledger sum, the SHA-256 of every photo's bytes, and
every password hash. A failed check rolls everything back. It prints, for each old table, the
rows read, written and skipped with the reason, the old tables dropped with their row counts,
the rows reported for a decision, and the checks.

A row "reported for a decision" is listed by table and id with the reason, and is not imported;
the run still succeeds. Settle each one in the old database before the real run, or by hand in
the new one before opening the service. Two runs over the same old data write the same rows with
the same ids, so the import can be rehearsed and the results compared.

"Old" means the database the migration chain in `supabase/migrations` builds (commit
`ba0600f`): 75 tables in 13 schemas, plus Supabase's own `auth` schema. Production was not built
from that chain alone. [What production holds instead](#what-production-holds-instead) lists
the differences, checked against a dump of the live database on 2026-12-20. The importer reads
either shape.

## Rules for every table

- **Straight copy.** A column this document does not mention keeps its name and its value.
- **Users.** A row is carried over only when every user it names is carried over (see
  [Accounts](#accounts)); `reports.target_id` is the one exception. The old tables hang partly on
  `public.profiles(id)` and partly on `auth.users(id)`; the new ones all hang on `users(id)`.
- **Ids.** uuid ids are kept. Bigint ids (`connections`, `user_interests`, `availability`) are
  joined on while mapping and then assigned anew in the old order; no new table refers to one.
- **Times.** The new columns hold milliseconds, so old values lose their microseconds. Where
  an old `created_at` or `updated_at` is null and the new column is required, the value is the
  time of the import unless the table's section names a better source.
- **Values the new checks refuse.** The new tables check the same lengths and choices the old
  API enforced, so old rows fit. The exception is a `public.profiles` row with no
  `public.account_profiles` row, which may be older than that validation. A value there that a
  new check refuses (an empty or over-long name, a bio over 1000 characters, a city over 120
  characters) has no automatic mapping, and the row is reported for a decision instead of being
  altered. The importer applies the same test to every profile row.
- **Records of past requests.** The old tables that only remember which client requests were
  already answered (`garden_private.receipts`, `photo_private.requests`,
  `location_private.requests`, `social_private.send_requests`) are not carried over: no client
  that could repeat one of those requests exists after the cutover. Where a new table keeps
  the request id on the row itself and requires it (`messages.client_request_id`,
  `reports.request_id`), the old id is copied.

## Accounts

`auth.users` becomes `users`. A user is carried over unless `deleted_at` is set,
`is_anonymous` is true or `email` is null. `users.email` is unique in lower case, so users whose
addresses differ only in case are all reported for a decision.

| `users` column | Source |
| --- | --- |
| `id` | `auth.users.id`, unchanged: every other table refers to it |
| `email` | `lower(email)` |
| `email_verified` | `email_confirmed_at is not null` |
| `name` | `''`: names are kept in `profiles` |
| `image` | null |
| `banned_until` | `banned_until`; `infinity` becomes `9999-12-31 00:00:00+00`, since the column takes only finite times, and `-infinity` null |
| `created_at` | `created_at` (the Garden's seven-day rule reads it) |
| `updated_at` | `updated_at`, or `created_at` when null |

Everything else in `auth.users` is dropped: tokens of flows in progress (`confirmation_token`,
`recovery_token`, `email_change*`, `reauthentication_token`; the user asks again),
`raw_app_meta_data` and `raw_user_meta_data` (nothing reads them), phone columns,
`last_sign_in_at`, `is_sso_user`, `is_super_admin`.

The ways of signing in become `accounts` rows, each with a new uuid `id` derived from the user
and the provider:

| Source | `accounts` row |
| --- | --- |
| `auth.users.encrypted_password` holding a bcrypt hash | `provider_id` `'credential'`, `account_id` the user's id as text, `password` the hash unchanged, `created_at` and `updated_at` from the user |
| `auth.identities` row with `provider = 'google'` | `provider_id` `'google'`, `account_id` the identity's `provider_id` (the Google subject), `created_at` and `updated_at` from the identity |
| `auth.identities` row with `provider = 'email'` | none: the password above is the whole of it |

A user whose `encrypted_password` is set but is not a bcrypt hash is reported for a decision.
The token and scope columns of `accounts` stay null. A user with no password hash and no Google
identity (one who only ever used a sign-in link) gets no `accounts` row and sets a password
through "forgot password": Better Auth creates the credential account on a reset when there is
none.

`auth.sessions` and `auth.refresh_tokens` are not carried over: everyone signs in again.
`auth.one_time_tokens`, `auth.flow_state` and `auth.mfa_*` are transient or unused. `sessions`
and `verifications` start empty.

## Old tables

Each of the 75 tables, with the new table it goes to or the reason it is dropped. The next
section gives the column mapping for every destination named here.

### `public`

| Old table | Goes to |
| --- | --- |
| `account_profiles` | `profiles` |
| `profiles` | `profiles` |
| `user_interests` | `profile_interests` |
| `profile_details` | `profile_details` |
| `profile_customization` | `profile_customizations` |
| `account_settings` | `settings` |
| `detailed_settings` | `settings` |
| `availability` | `availability_windows` |
| `blocks` | `blocks`, and `connections.revoked_at` |
| `connections` | `connections` |
| `connection_request_log` | `sent_connection_requests` |
| `conversations` | `conversations`, the `direct` ones only |
| `conversation_participants` | `conversation_participants` |
| `messages` | `messages` |
| `friends_search_location_refs` | `search_locations` with `mode` `'friends'` |
| `dating_search_location_refs` | `search_locations` with `mode` `'dating'` |
| `friends_search_preferences` | `friends_preferences` |
| `dating_owner_aggregates` | `dating_profiles` |
| `listings` | `events`, the SB Engaged events only |
| `ingestion_runs` | `ingestion_runs`, the SB Engaged runs only |
| `push_devices` | `push_devices` |
| `push_outbox` | Dropped. Rows are transient: the dispatcher sends one within seconds and prunes it after three days. A notification still unsent when the old system stops is not delivered. |
| `dating_matches` | Dropped. Dead: Dating connects people through `connections`. |
| `dining_menus` | Dropped with dining. |
| `event_profiles`, `event_interests`, `event_groups`, `event_group_members` | Dropped. The legacy "event company" feature, which no route serves; its group chats go with it. |
| `meetups`, `meetup_attendees`, `event_interest`, `listing_matchmaking_links` | Dropped with legacy meetups and listing compatibility. |
| `queue_entries`, `interaction_outcomes` | Dropped with the legacy queue and its ranking. |

### Private schemas

| Old table | Goes to |
| --- | --- |
| `photo_private.photos` | `photo_galleries`, `photos` and `photo_bytes` |
| `photo_private.captions` | `photos.caption` |
| `photo_private.requests` | Dropped: a record of past requests. |
| `garden_private.wallets` | `garden_wallets` |
| `garden_private.ledger` | `garden_ledger` |
| `garden_private.catalog` | Dropped as a table. The catalog is code: `backend/src/garden/catalog.ts`, with the same 26 items, costs and flags. |
| `garden_private.receipts` | Dropped: a record of past requests. A reward or paid action stays paid once through its `garden_ledger` key. |
| `usage_private.daily` | `usage_days` |
| `usage_private.presence` | `usage_presence` |
| `safety_private.reports` | `reports` |
| `safety_private.revoked_connections` | `connections.revoked_at` |
| `social_private.relationship_modes` | `connections.mode` |
| `social_private.send_requests` | Dropped: `messages.client_request_id` already holds the same id. |
| `matching_private.scoring_settings` | `schedule_settings` |
| `location_private.assertions` | `search_locations`: `origin`, `created_at`, `expires_at` |
| `location_private.map_selections` | `search_locations.origin` |
| `location_private.requests` | Dropped: a record of past requests. |
| `location_private.places` | Dropped. The reviewed catalogue of places backed the catalogue routes, which no client calls; Photon answers place searches, and a search location keeps its own label and position. The import reads it once, to tell whether a catalogue-based location is still valid. |
| `location_private.map_signing_key` | Dropped. It signed the map tickets Google's flow needed; the new flow has none. |
| `ingestion_private.sbengaged_control` | `event_sources`, the row for `'sbengaged'` |
| `ingestion_private.sbengaged_photos` | `event_photo_lookups` |
| `hosting_private.dining_schedule_state` | Dropped with dining. |
| `deployment_private.product_versions` | Dropped. It recorded which SQL bundle was installed; migrations are tracked by Drizzle. |
| `active_friends_private.commands`, `group_members`, `groups`, `messages`, `occupancy`, `policy`, `proposal_members`, `proposals`, `ready`, `unit_members`, `units` | Dropped with Active Friends, group chats included. |
| `event_group_private.jobs`, `members`, `notifications`, `proposals`, `queue`, `settings`, `workers` | Dropped with the event-group queue. |

## New tables

For each new table: where its rows come from, and the source of every column that is not a
straight copy.

### `profiles`

One row per user who has a row in `public.account_profiles` or `public.profiles`.

| Column | Source |
| --- | --- |
| `user_id` | `id` |
| `username`, `display_name` | From `account_profiles` when the user has a row there, otherwise from `profiles`; surrounding white space removed (the old check measured the trimmed length but stored the value as given) |
| `bio` | From the same row as the names |
| `birthdate` | `profiles.birthdate`; null when the user has no `profiles` row or no birthdate, which leaves them not onboarded |
| `city` | `profiles.location_city`, trimmed; null when empty |
| `created_at`, `updated_at` | From the same row as the names; when null, the user's `created_at` |

Dropped: `avatar_url` (a photo is addressed by its id), `profiles.latitude` and `longitude`
(position is a search location's), `profiles.last_seen_at` (nothing writes it) and
`profiles.is_active` (see `settings` below for the rows where it is false).

The new table has one unique index on `lower(username)`; each old table had its own. Two users
whose chosen names collide only across the two old tables, or only in case, need a decision by
hand: the profiles of all of them are reported for a decision.

### `profile_interests`

From `public.user_interests`, rows with a `profile_id`.

| Column | Source |
| --- | --- |
| `user_id` | `profile_id` |
| `label` | `text`, trimmed. Two labels of one user that are equal once trimmed are one row, the one with the smaller old id. A label over 120 characters never counted as an interest and is not carried over. |
| `created_at` | `created_at`; when null, the profile's |
| `id` | New, in the order of the old ids: that order is the order interests are shown in |

Dropped: `embedding`. Only the legacy queue, listing compatibility and the event-group queue
read it, and all three are gone.

### `profile_details`

From `public.profile_details`, whose `facts` document becomes columns.

| Column | Source |
| --- | --- |
| `education`, `occupation` | `facts.education`, `facts.occupation` |
| `languages` | `facts.languages`, in the same order |
| `show_education`, `show_occupation`, `show_languages` | `facts.visibility.education`, `.occupation`, `.languages` |

### `profile_customizations`

From `public.profile_customization`, whose `customization` document becomes columns.

| Column | Source |
| --- | --- |
| `interest_order` | `customization.interestOrder`, in the same order |
| `education_audience`, `occupation_audience`, `languages_audience` | `customization.audiences.education`, `.occupation`, `.languages` |
| `garden_item` | `customization.gardenItem` |
| `prompts` | `customization.prompts`; `[]` when the key is absent |
| `dating_bio` | `customization.datingBio`; null when the key is absent |

### `photo_galleries`, `photos` and `photo_bytes`

`photo_galleries` takes one row per `photo_private.photos` row: `user_id`, `revision` and
`updated_at` unchanged. A row whose `jpeg` is null (the user removed their photos) becomes a
gallery with no photos.

The old images are `bytea` values in that same row: the primary photo in `jpeg` and up to three
more in the array `extra_jpegs`. Each stored image becomes one `photo_bytes` row and one
`photos` row that share an id and a `user_id`, so the import is a copy from one table to two,
with the array unnested in order.

| Column | Source |
| --- | --- |
| `photo_bytes.photo_id` and `photos.id` | One new uuid for both, derived from the user and the position |
| `photo_bytes.user_id` and `photos.user_id` | `user_id` |
| `photo_bytes.bytes` | The image, byte for byte |
| `photos.position` | 1 for `jpeg`; 2, 3, 4 for the elements of `extra_jpegs` in order |
| `photos.content_type` | `'image/jpeg'` |
| `photos.byte_size` | The length of the bytes |
| `photos.width`, `photos.height` | Read from the JPEG's header |
| `photos.caption` | `photo_private.captions.caption` of the same user where `image_sha` is the SHA-256 of the bytes; null when there is none |
| `photos.created_at` | `photo_private.photos.updated_at` |

The old API accepted an image only after its own processing (a baseline JPEG of at most 512 by
512 pixels and 262,144 bytes) and processed it again on every read. The new one serves the
stored bytes as they are, so an image the import finds outside that profile is reported for a
decision instead of being copied, and the rest of that user's gallery with it: a gallery with a
gap in its positions is not one the API could have made.

### `settings`

One row per user who has a row in `public.account_settings` or `public.detailed_settings`.

| Column | Source |
| --- | --- |
| `notifications`, `availability`, `discoverable`, `location` | The same keys of `account_settings.settings`, when it is exactly those four booleans |
| `messages`, `matches` | The same keys of `detailed_settings.settings`; the column default when the user has no row there |
| `friends_discovery`, `dating_discovery` | `detailed_settings.settings.friendsDiscovery`, `.datingDiscovery`; the column default when there is no row |
| `revision` | `detailed_settings.revision`; 1 when the user has no row there |
| `updated_at` | `account_settings.updated_at`; the time of the import when there is no row there |

A user without a `settings` row has the defaults, which include `discoverable` on. The old rule
hid some users whom that default would now show, so each of them gets a `settings` row that
keeps them hidden until they choose otherwise:

- a user with a `public.profiles` or `detailed_settings` row but no `account_settings` row, or
  one whose `settings` is not exactly the four booleans: `discoverable` and `notifications` false (the old rules read an unknown
  master as off), `location` false, `availability` at its default;
- a user whose `profiles.is_active` is false: `discoverable` false.

Dropped: `account_settings.preferences` (`intents`, `usual`, `distance`, `group`), which only
the legacy discoverability rule read, `account_settings.completed`, which nothing read, and
`detailed_settings.settings.plans`, the notification switch of event groups, which went with them.

### `garden_wallets` and `garden_ledger`

From `garden_private.wallets` and `garden_private.ledger`.

| Column | Source |
| --- | --- |
| `user_id` | `owner` |
| `garden_wallets.owned`, `unlocks` | The JSON arrays of the same name as text arrays, in the same order |
| `garden_wallets.revision` | `revision` (integer there, bigint here) |

`balance`, `positions`, `costs`, `undo`, `created_at` and the ledger's `key`, `amount` and
`created_at` are straight copies. The ledger keys keep their meaning: `welcome`, `daily:<date>`,
`weekly:<monday>`, `profile`, `connection:<user id>`, `touch:<monday>`, `action:<request id>`.

A ledger row of a user with no wallet is not carried over. A wallet whose balance differs from
the sum of its ledger is copied as it is, and the import prints a note naming it.

### `usage_days` and `usage_presence`

Straight copies of `usage_private.daily` and `usage_private.presence`.

### `blocks`

A straight copy of `public.blocks`. A null `created_at` becomes the time of the import.

A row whose `blocker_id` equals its `blocked_id` is left out. The old table accepted one until
its guard trigger was installed, the new `blocks_not_self_check` refuses it, and a block on
oneself never had an effect.

### `reports`

From `safety_private.reports`.

| Column | Source |
| --- | --- |
| `reporter_id` | `actor_id`; null when that user is not carried over |

A report is carried over whether or not the account it is about still exists: `target_id` has no
foreign key. Reports by deleted accounts are not in the source, because the old foreign key
deleted them with their author; the new one keeps them and clears `reporter_id`. A report whose
`actor_id` equals its `target_id` is left out: `reports_not_self_check` refuses it.

### `search_locations`

From `public.friends_search_location_refs` and `public.dating_search_location_refs`, each row
joined to its `location_private.assertions` row on `(mode, id)`.

| Column | Source |
| --- | --- |
| `id` | The ref's `id`, kept: the preferences point at it |
| `user_id` | The ref's `user_id` |
| `mode` | `'friends'` or `'dating'`, by the table the ref is in |
| `area_label` | The ref's `area_label` |
| `location` | The point at the ref's `longitude` and `latitude` |
| `origin` | By the assertion's `method`: for `selected-area`, `location_private.map_selections.origin`; for `geocoded-area`, `'place-search'`; for `device-reported`, `'device-assisted'` |
| `request_id` | null |
| `created_at` | The assertion's `issued_at` |
| `expires_at` | The assertion's `expires_at`. Every old location expires: within 29 days when it came from Google's map, as Google's terms require, and within 30 days or one hour otherwise. Carried-over locations keep their date and are purged when it passes. |

A ref is carried over only while the old rule (`location_private.usable`) would still accept it:

- its `usable` is true, and it has an assertion for the same mode whose `actor_id` is the ref's
  `user_id` and which has not expired;
- a `selected-area` assertion has its `map_selections` row. These are the areas chosen on the
  map, the only kind the current app creates;
- a `geocoded-area` assertion, which only the catalogue routes created, names a place that is
  still enabled and verified, sits at the ref's coordinates and still carries the ref's label
  (for a `home` ref: one of the place's aliases matches the profile's city).

Preferences that point at a ref that is not carried over lose their search area, as they would
have under the old rule.

Only carried-over locations have an `expires_at`. One chosen after the cutover has none and
lasts until its owner chooses another.

The purge job also deletes a location that is more than a day old once no `friends_preferences`
or `dating_profiles` row points at it, and every carried-over location is that old. A ref that
no preferences point at is therefore not worth carrying over. The ones that are pointed at must
not be seen by the purge before the rows that point at them are: import the three tables in one
transaction, or while no API node runs.

One rule differs for what is carried over: a location whose `origin` is `'device-assisted'` is
usable only while its owner's `location` setting is on. The old rule checked that setting once,
when the area was chosen, so a `device-reported` ref is carried over only when its owner's new
`location` setting is on.

Dropped: the refs' `source` (`home` or `temporary`; a home area was tied to the profile's city
through the place catalogue, which is gone), `assertions.place_id` and `accuracy_meters`,
`map_selections.provider_place_id` (Google's place id).

### `friends_preferences`

From `public.friends_search_preferences`, whose `preferences` document becomes columns.

| Column | Source |
| --- | --- |
| `age_min`, `age_max`, `radius_miles`, `goals` | `preferences.ageMin`, `.ageMax`, `.radiusMiles`, `.goals` |
| `search_location_id` | `preferences.searchArea.resolvedLocationRef`, when that location is carried over as this user's `friends` location; otherwise null |
| `updated_at` | The time of the import |

`revision` and `setup_started` are straight copies. Dropped: `preferences.searchArea.source` and
`.areaLabel`; the label shown is the location's own.

### `dating_profiles`

From `public.dating_owner_aggregates`, whose `profile` and `search` documents become columns.

| Column | Source |
| --- | --- |
| `revision` | The greater of `profile_revision` and `search_revision` |
| `gender`, `sexuality`, `intent`, `style`, `enabled` | The same keys of `profile` |
| `height_inches` | `profile.heightInches` |
| `show_gender`, `show_sexuality`, `show_height` | `profile.visibility.gender`, `.sexuality`, `.height` |
| `clarified_targets` | `profile.clarifiedTargets`, in the same order |
| `targets_anyone`, `target_genders` | Computed from the gender, sexuality and clarified targets by `datingTargetColumns` in `backend/src/rules/dating.ts`, as on every save |
| `age_min`, `age_max`, `radius_miles` | `search.ageMin`, `.ageMax`, `.radiusMiles`; all null when `search` is JSON `null` |
| `search_location_id` | `search.searchArea.resolvedLocationRef`, when that location is carried over as this user's `dating` location; otherwise null |
| `updated_at` | The time of the import |

Dropped: `search.searchArea.source` and `.areaLabel`.

### `schedule_settings`

A straight copy of `matching_private.scoring_settings`.

### `availability_windows`

From `public.availability`, rows with a `profile_id`.

| Column | Source |
| --- | --- |
| `user_id` | `profile_id` |
| `day_of_week` | `dow` |
| `id` | New, in the order of the smallest old id among the rows a window comes from |
| `created_at` | The earliest `created_at` among those rows |

Windows of one user on one day do not overlap in the new table. The old API refused overlaps,
but the old table did not, so rows from before that check may overlap: windows of one user and
day that overlap or share a start become one window from the earliest start to the latest end.

### `connections`

From `public.connections`.

| Column | Source |
| --- | --- |
| `id` | New |
| `mode` | `social_private.relationship_modes.mode` of the row whose `connection_id` is this connection's old id; null when there is none. A `relationship_modes` row with a null `connection_id` describes a connection that no longer exists and is not carried over. |
| `revoked_at` | Set when the old id is in `safety_private.revoked_connections`, or a block exists between the two users in either direction: the earliest such block's `created_at`, or the time of the import when there is no block any more. Null otherwise. |

`user_a`, `user_b`, `status`, `initiated_by`, `created_at` and `responded_at` are straight
copies. Without `revoked_at`, two people who blocked and later unblocked each other would be
connected again.

### `sent_connection_requests`

From `public.connection_request_log`: `user_id` from `initiated_by`, `created_at` unchanged,
`id` new. Only rows of the last 24 hours count towards the allowance; older ones need not be
carried over.

### `conversations`, `conversation_participants` and `messages`

From `public.conversations` rows with `kind = 'direct'`, and their participants and messages.
A conversation is carried over only when both of its users are, each with a participant row.
Group conversations (`kind = 'event_group'`) are dropped with their participants and messages.

| Column | Source |
| --- | --- |
| `conversations.user_a`, `user_b` | The two user ids in `source_key`, which reads `direct:<smaller id>:<greater id>` |
| `conversation_participants.last_read_seq` | `last_read_seq`, and no greater than the conversation's `last_seq` |
| `messages.client_request_id` | `client_request_id`. It is unique per sender in the new table and was unique per sender and conversation in the old one; should two messages of one sender share one, the later by `created_at` gets a new uuid derived from its message id. |

`conversations.id`, `last_seq` and `created_at`, and `messages.id`, `conversation_id`, `seq`,
`sender_id`, `body` and `created_at`, are straight copies. A message with a null `sender_id`
belongs to a conversation one of whose users was deleted, which is not carried over.

Dropped: `conversations.kind` and `source_key`; `conversation_participants.joined_at`,
`joined_after_seq` (always 0 in a direct conversation) and `left_at` (whether a conversation is
shown follows from the connection, in `rules/connections.ts`).

Every accepted connection needs its conversation. The API opens one only when a request is
accepted, so an accepted pair that arrives without one gets a conversation with `last_seq` 0
and a participant row for each of the two; otherwise they would be connected and unable to
write to each other. Its id is derived from the two users, and its `created_at` is the
connection's `responded_at`, or its `created_at` when that is null.

### `events`, `event_sources`, `event_photo_lookups` and `ingestion_runs`

`events` takes the `public.listings` rows with `listing_type = 'event'` and
`source = 'sbengaged'`, ids kept because chat messages link to `/events/<id>`.

| Table | Source |
| --- | --- |
| `events` | `location` is the point at `longitude` and `latitude`, null when they are null. Every other column is a straight copy. |
| `event_sources` | One row: `source` `'sbengaged'`; `cooldown_until` from `ingestion_private.sbengaged_control` when it lies in the future and null otherwise (the old default is `-infinity`); `updated_at` unchanged |
| `event_photo_lookups` | `ingestion_private.sbengaged_photos`, for the events carried over: `event_id` from `listing_id`, the rest straight copies |
| `ingestion_runs` | The `public.ingestion_runs` rows with `source = 'sbengaged'`, without `created_at` and `updated_at`. The table is a log for the people operating the service; nothing else reads it. |

Dropped: `listings.listing_type`, `region` and `postal_code`; the leases of
`sbengaged_control` (`sync_token`, `sync_until`, `photo_token`, `photo_until`,
`photo_next_run_at`) and of `sbengaged_photos` (`lease_token`, `lease_until`), which nothing
needs any more: the job queue runs each job on one instance per tick, a counter in
`rate_limits` allows one round per time slot, and a lookup that is being worked on is held back
through its `next_attempt_at`; and `sbengaged_control.mode` and `snapshot`, which split
ingestion between a producing and a mirroring deployment. Listings of any other source are not
carried over: nothing ingests them any more, so nothing would correct or retire them. An old
chat card that points at one finds no event.

### `push_devices`

A straight copy of `public.push_devices`.

A token works only with the Firebase project that issued it. If the app moves to another
Firebase project before the cut-over, the copied tokens can never be sent to, and each phone
registers a new one the first time the new app starts with notifications switched on; the copy
is then of no use and may be left out.

### Tables that start empty

`sessions`, `verifications`, `rate_limits`, `idempotency_keys`, `push_outbox`, and the job
queue's own `pgboss` schema, which the API creates when it starts.

## What production holds instead

The mapping above was read from the migration chain and from a local database built from it.
Production differs in the ways below (`docs/archive/contract/matchmaking-safety.md` §0.1 and §4.5).
A read-only dump of the live database, taken on 2026-12-20, confirmed the first two: every other
query of the importer runs on it unchanged. The importer detects each one by itself
(`backend/tools/legacy-import/bigint-messages.ts`), and `old-schema-production.sql` gives the
tests the same shape.

A rehearsal on that dump committed with every check passing and nothing reported for a
decision; two runs gave the same rows and ids, except `updated_at` of `settings`,
`friends_preferences` and `dating_profiles`, which is the time of the import. An imported user
signed in and read their conversations, profile and Garden through the API.

**Conversations and messages are the legacy bigint tables.**

| In production | Mapping |
| --- | --- |
| `public.conversations(id bigint, user_a, user_b, created_at)` | `conversations`: `user_a`, `user_b` and `created_at` from it |
| `social_private.conversations(legacy_id, id uuid)` | `conversations.id` is this `id`: the one clients know |
| `public.messages(id bigint, conversation_id, sender_id, body, read_at, created_at)` | `messages`: `sender_id`, `body`, `created_at` from it |
| `social_private.messages(legacy_id, id uuid)` | `messages.id` is this `id` |
| the bigint `messages.id`, which clients were sent as `seq` | `messages.seq` is the message's place in its conversation in ascending bigint id: 1, 2, 3, … The old values run across all conversations and leave gaps, which the new table does not allow. `conversations.last_seq` is the number of messages. |
| `social_private.send_requests(actor_id, request_id, message_id bigint)` | `messages.client_request_id` is the `request_id` of the row for that message; a new uuid for a message without one |
| `social_private.read_states(conversation_id, actor_id, seq)` and `messages.read_at` | `conversation_participants.last_read_seq` is the new `seq` of the newest message the user has read: one whose bigint id is at most their `read_states.seq`, or one from the other person with `read_at` set. 0 when there is none. |
| no `conversation_participants` table | Two rows per conversation, one for each of `user_a` and `user_b` |
| `messaging_archive.conversations`, `.messages`, `.conversation_participants` | Nothing: the bundle moved the uuid tables there only when they were empty |

**The request allowance is counted differently.** The legacy body of
`connections_before_insert` counts `public.connections` rows of the last 24 hours and never
writes `connection_request_log`. Where that body is live the log is stale, and
`sent_connection_requests` takes one row per `connections` row created in the last 24 hours
instead: `user_id` from `initiated_by`, `created_at` unchanged.

**Revocations.** `safety_private.revoked_connections` exists in both variants, but a block
placed before its trigger was installed has no row there. That is why `connections.revoked_at`
is also set from the blocks themselves.

**Sources of listings and runs.** `ingestion_runs.source` also takes `ticketmaster`,
`nutrislice_sbu` and `sbu_hospital`, and `listings` may still hold `ticketmaster` events from
before that ingestion was switched off. Only `sbengaged` rows are carried over.

**Tables to count before relying on "dropped".** The contract marks these as "check
production": `event_profiles`, `event_interests`, `event_groups`, `event_group_members`,
`meetup_attendees`, and `conversations` rows of `kind = 'event_group'`. They belong to features
that are gone, so rows there are left behind knowingly, not by oversight.
