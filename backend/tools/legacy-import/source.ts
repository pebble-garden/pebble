import pg from 'pg'
import { countsRequestsFromConnections, hasBigintMessages, readBigintMessages, readRequestsFromConnections } from './bigint-messages.js'

// Reads the old Supabase database. Everything is read in one `repeatable read`, `read only`
// transaction, so the whole import sees one snapshot and cannot write to it.

const INT8 = 20
const DATE = 1082

// Every bigint the import reads (ids, revisions, sequence numbers) is below 2^53. Calendar days
// stay strings so that no time zone shifts them.
const types = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (oid === INT8) return (value: string) => Number(value)
    if (oid === DATE) return (value: string) => value
    return pg.types.getTypeParser(oid, format)
  }) as typeof pg.types.getTypeParser,
}

export interface OldUser {
  id: string
  email: string | null
  encrypted_password: string | null
  email_verified: boolean
  banned_until: Date | null
  created_at: Date | null
  updated_at: Date | null
  deleted: boolean
  is_anonymous: boolean
}

export interface OldIdentity { user_id: string, provider: string, provider_id: string, created_at: Date | null, updated_at: Date | null }

export interface OldProfile {
  id: string
  has_account_profile: boolean
  ap_username: string | null
  ap_display_name: string | null
  ap_bio: string | null
  ap_created_at: Date | null
  ap_updated_at: Date | null
  has_profile: boolean
  username: string | null
  display_name: string | null
  bio: string | null
  birthdate: string | null
  location_city: string | null
  // `profile_language_key` of the city: the old comparison key for names.
  city_key: string | null
  is_active: boolean | null
  created_at: Date | null
  updated_at: Date | null
}

export interface OldInterest { id: number, profile_id: string, text: string, created_at: Date | null }
export interface OldDetails { user_id: string, revision: number, facts: { education: string, occupation: string, languages: string[], visibility: Record<'education' | 'occupation' | 'languages', boolean> } }
export interface OldCustomization {
  user_id: string
  revision: number
  updated_at: Date
  customization: {
    interestOrder: string[]
    audiences: Record<'education' | 'occupation' | 'languages', string>
    gardenItem: string | null
    prompts?: unknown[]
    datingBio?: string | null
  }
}
export interface OldAccountSettings { user_id: string, settings: unknown, updated_at: Date }
export interface OldDetailedSettings { user_id: string, revision: number, settings: Record<'messages' | 'matches' | 'friendsDiscovery' | 'datingDiscovery', boolean> }
export interface OldAvailability { id: number, profile_id: string, dow: number, start_time: string, end_time: string, created_at: Date | null }
export interface OldBlock { blocker_id: string, blocked_id: string, created_at: Date | null }
export interface OldConnection {
  id: number
  user_a: string | null
  user_b: string | null
  status: string
  initiated_by: string
  created_at: Date | null
  responded_at: Date | null
  mode: string | null
  revoked: boolean
  blocked: boolean
  first_block_at: Date | null
}
export interface OldRelationshipMode { user_a: string, user_b: string, connection_id: number | null }
export interface OldRequestLog { initiated_by: string, created_at: Date }
export interface OldConversation { id: string, kind: string, source_key: string, last_seq: number, created_at: Date }
export interface OldParticipant { conversation_id: string, user_id: string, last_read_seq: number }
export interface OldMessage { id: string, conversation_id: string, seq: number, sender_id: string | null, body: string, created_at: Date, client_request_id: string }

/** A search location ref with the assertion and the catalogue place it rests on. */
export interface OldLocationRef {
  mode: 'friends' | 'dating'
  id: string
  user_id: string
  source: string
  area_label: string
  latitude: number
  longitude: number
  usable: boolean
  method: string | null
  actor_id: string | null
  issued_at: Date | null
  expires_at: Date | null
  map_origin: string | null
  place_enabled: boolean | null
  place_verified_until: Date | null
  place_latitude: number | null
  place_longitude: number | null
  place_label: string | null
  // `profile_language_key` of each alias: the old comparison key for names.
  place_alias_keys: string[] | null
}

interface SearchArea { source: string, areaLabel?: string, resolvedLocationRef: string | null }
export interface OldFriendsPreferences {
  user_id: string
  revision: number
  setup_started: boolean
  preferences: { ageMin: number, ageMax: number, radiusMiles: number, goals: string[], searchArea: SearchArea }
}
export interface OldDatingAggregate {
  user_id: string
  profile_revision: number
  search_revision: number
  profile: {
    gender: string
    sexuality: string
    intent: string
    style: string
    heightInches: number | null
    visibility: Record<'gender' | 'sexuality' | 'height', boolean>
    clarifiedTargets: string[]
    enabled: boolean
  }
  search: { ageMin: number, ageMax: number, radiusMiles: number, searchArea: SearchArea } | null
}
export interface OldScoringSettings { user_id: string, revision: number, time_zone: string | null, show_availability: boolean }
export interface OldWallet {
  owner: string
  balance: number
  revision: number
  owned: string[]
  unlocks: string[]
  positions: Record<string, { x: number, y: number }>
  costs: Record<string, number>
  undo: unknown[]
  created_at: Date
}
export interface OldLedgerEntry { owner: string, key: string, amount: number, created_at: Date }
export interface OldUsageDay { user_id: string, day: string, seconds: number, profile_opens: number }
export interface OldPresence { user_id: string, last_beat: Date }
export interface OldReport { actor_id: string, request_id: string, id: string, target_id: string, reason: string, context: string, received_at: Date }
export interface OldGallery { user_id: string, revision: number, updated_at: Date, jpeg: Buffer | null, extra_jpegs: Buffer[] }
export interface OldCaption { user_id: string, image_sha: Buffer, caption: string }
export interface OldListing {
  id: string
  listing_type: string
  title: string
  description: string | null
  category: string | null
  starts_at: Date | null
  ends_at: Date | null
  location_name: string | null
  address: string | null
  city: string | null
  latitude: number | null
  longitude: number | null
  image_url: string | null
  status: string
  source: string
  external_id: string
  source_url: string | null
  last_synced_at: Date | null
  missed_sync_count: number
  details_synced_at: Date | null
  created_at: Date
  updated_at: Date
}
export interface OldSbengagedControl { cooldown_until: Date | null, updated_at: Date }
export interface OldPhotoLookup { listing_id: string, next_attempt_at: Date, checked_at: Date | null, outcome: string, attempts: number, failures: number, last_http_status: number | null }
export interface OldIngestionRun {
  id: string
  source: string
  mode: string
  status: string
  window_starts_at: Date | null
  window_ends_at: Date | null
  started_at: Date
  finished_at: Date | null
  request_count: number
  fetched_count: number
  accepted_count: number
  skipped_count: number
  upserted_count: number
  reset_count: number
  missed_count: number
  inactivated_count: number
  deleted_count: number
  error_summary: unknown[]
}
export interface OldPushDevice { token: string, user_id: string, platform: string, created_at: Date, last_seen_at: Date }

/** Everything the import reads except the photo bytes, which are read in batches. */
export interface Snapshot {
  // The moment the snapshot was taken: "the time of the import" wherever the mapping needs one.
  now: Date
  users: OldUser[]
  identities: OldIdentity[]
  profiles: OldProfile[]
  interests: OldInterest[]
  details: OldDetails[]
  customizations: OldCustomization[]
  accountSettings: OldAccountSettings[]
  detailedSettings: OldDetailedSettings[]
  availability: OldAvailability[]
  blocks: OldBlock[]
  connections: OldConnection[]
  relationshipModes: OldRelationshipMode[]
  requestLog: OldRequestLog[]
  // Where `requestLog` was read from: the log, or the connections where the log is stale.
  requestLogFrom: string
  conversations: OldConversation[]
  participants: OldParticipant[]
  messages: OldMessage[]
  locationRefs: OldLocationRef[]
  friendsPreferences: OldFriendsPreferences[]
  datingAggregates: OldDatingAggregate[]
  scoringSettings: OldScoringSettings[]
  wallets: OldWallet[]
  ledger: OldLedgerEntry[]
  usageDays: OldUsageDay[]
  presence: OldPresence[]
  reports: OldReport[]
  captions: OldCaption[]
  galleryCount: number
  listings: OldListing[]
  sbengagedControl: OldSbengagedControl | null
  photoLookups: OldPhotoLookup[]
  ingestionRuns: OldIngestionRun[]
  pushDevices: OldPushDevice[]
  // Row counts of the old tables that are dropped; a table missing from the database is absent.
  dropped: Map<string, number | null>
}

/** Old tables that are not carried over, with the reason. docs/DATA-MIGRATION.md explains each. */
export const DROPPED_TABLES: ReadonlyArray<readonly [string, string]> = [
  ['public.push_outbox', 'transient notifications'],
  ['public.dating_matches', 'dead: Dating connects through connections'],
  ['public.dining_menus', 'dining is dropped'],
  ['public.event_profiles', 'the event company feature is dropped'],
  ['public.event_interests', 'the event company feature is dropped'],
  ['public.event_groups', 'the event company feature is dropped'],
  ['public.event_group_members', 'the event company feature is dropped'],
  ['public.meetups', 'legacy meetups are dropped'],
  ['public.meetup_attendees', 'legacy meetups are dropped'],
  ['public.event_interest', 'legacy meetups are dropped'],
  ['public.listing_matchmaking_links', 'listing compatibility is dropped'],
  ['public.queue_entries', 'the legacy queue is dropped'],
  ['public.interaction_outcomes', 'the legacy queue is dropped'],
  ['photo_private.requests', 'a record of past requests'],
  ['garden_private.catalog', 'the catalog is code'],
  ['garden_private.receipts', 'a record of past requests'],
  ['social_private.send_requests', 'messages keep their request ids'],
  ['location_private.requests', 'a record of past requests'],
  ['location_private.places', 'read only to judge catalogue-based locations'],
  ['location_private.map_signing_key', 'map tickets are gone'],
  ['hosting_private.dining_schedule_state', 'dining is dropped'],
  ['deployment_private.product_versions', 'migrations are tracked by Drizzle'],
  ...['commands', 'group_members', 'groups', 'messages', 'occupancy', 'policy', 'proposal_members', 'proposals', 'ready', 'unit_members', 'units']
    .map(table => [`active_friends_private.${table}`, 'Active Friends is dropped'] as const),
  ...['jobs', 'members', 'notifications', 'proposals', 'queue', 'settings', 'workers']
    .map(table => [`event_group_private.${table}`, 'the event-group queue is dropped'] as const),
]

export interface Source {
  snapshot: Snapshot
  /** The galleries in batches, ordered by user id. */
  galleries(batchSize: number): AsyncGenerator<OldGallery[]>
  close(): Promise<void>
}

export async function openSource(connectionString: string): Promise<Source> {
  const client = new pg.Client({ connectionString, types })
  await client.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const snapshot = await readSnapshot(client)
    return {
      snapshot,
      async *galleries(batchSize: number) {
        let after = '00000000-0000-0000-0000-000000000000'
        for (;;) {
          const { rows } = await client.query<OldGallery>(
            'select user_id, revision, updated_at, jpeg, extra_jpegs from photo_private.photos where user_id > $1 order by user_id limit $2',
            [after, batchSize],
          )
          if (rows.length === 0) return
          yield rows
          after = rows.at(-1)!.user_id
        }
      },
      async close() {
        await client.query('rollback').catch(() => {})
        await client.end()
      },
    }
  } catch (error) {
    await client.end()
    throw error
  }
}

async function readSnapshot(client: pg.Client): Promise<Snapshot> {
  const all = async <Row extends object>(text: string) => (await client.query<Row>(text)).rows
  const [{ now }] = await all<{ now: Date }>('select now()') as [{ now: Date }]

  const dropped = new Map<string, number | null>()
  for (const [table] of DROPPED_TABLES) {
    const [{ present }] = await all<{ present: boolean }>(`select to_regclass('${table}') is not null as present`) as [{ present: boolean }]
    dropped.set(table, present ? (await all<{ n: number }>(`select count(*) as n from ${table}`))[0]!.n : null)
  }

  const bigintMessages = await hasBigintMessages(client)
    ? await readBigintMessages(client)
    : {
        conversations: await all<OldConversation>('select id, kind, source_key, last_seq, created_at from public.conversations order by id'),
        participants: await all<OldParticipant>('select conversation_id, user_id, last_read_seq from public.conversation_participants order by conversation_id, user_id'),
        messages: await all<OldMessage>('select id, conversation_id, seq, sender_id, body, created_at, client_request_id from public.messages order by conversation_id, seq'),
      }

  return {
    now,
    dropped,
    users: await all(`
      select id, email, encrypted_password, email_confirmed_at is not null as email_verified,
        case when banned_until = 'infinity' then timestamptz '9999-12-31 00:00:00+00'
          when banned_until = '-infinity' then null else banned_until end as banned_until,
        created_at, updated_at, deleted_at is not null as deleted, is_anonymous
      from auth.users order by id`),
    identities: await all('select user_id, provider, provider_id, created_at, updated_at from auth.identities order by user_id, provider, provider_id'),
    profiles: await all(`
      select ids.id,
        ap.id is not null as has_account_profile, ap.username as ap_username, ap.display_name as ap_display_name,
        ap.bio as ap_bio, ap.created_at as ap_created_at, ap.updated_at as ap_updated_at,
        p.id is not null as has_profile, p.username, p.display_name, p.bio, p.birthdate, p.location_city,
        public.profile_language_key(p.location_city) as city_key, p.is_active, p.created_at, p.updated_at
      from (select id from public.account_profiles union select id from public.profiles) ids
      left join public.account_profiles ap on ap.id = ids.id
      left join public.profiles p on p.id = ids.id
      order by ids.id`),
    interests: await all('select id, profile_id, text, created_at from public.user_interests where profile_id is not null order by id'),
    details: await all('select user_id, revision, facts from public.profile_details order by user_id'),
    customizations: await all('select user_id, revision, customization, updated_at from public.profile_customization order by user_id'),
    accountSettings: await all('select user_id, settings, updated_at from public.account_settings order by user_id'),
    detailedSettings: await all('select user_id, revision, settings from public.detailed_settings order by user_id'),
    availability: await all('select id, profile_id, dow, start_time::text, end_time::text, created_at from public.availability where profile_id is not null order by id'),
    blocks: await all('select blocker_id, blocked_id, created_at from public.blocks order by blocker_id, blocked_id'),
    connections: await all(`
      select c.id, c.user_a, c.user_b, c.status, c.initiated_by, c.created_at, c.responded_at, m.mode,
        exists (select 1 from safety_private.revoked_connections r where r.connection_id = c.id) as revoked,
        b.n > 0 as blocked, b.first_at as first_block_at
      from public.connections c
      left join social_private.relationship_modes m on m.connection_id = c.id
      cross join lateral (
        select count(*) as n, min(created_at) as first_at from public.blocks
        where (blocker_id = c.user_a and blocked_id = c.user_b) or (blocker_id = c.user_b and blocked_id = c.user_a)
      ) b
      order by c.id`),
    relationshipModes: await all('select user_a, user_b, connection_id from social_private.relationship_modes order by user_a, user_b'),
    ...(await countsRequestsFromConnections(client)
      ? { requestLog: await readRequestsFromConnections(client), requestLogFrom: 'public.connections (the log is stale)' }
      : { requestLog: await all<OldRequestLog>('select initiated_by, created_at from public.connection_request_log order by created_at, initiated_by'), requestLogFrom: 'public.connection_request_log' }),
    ...bigintMessages,
    locationRefs: await all(`
      select r.mode, r.id, r.user_id, r.source, r.area_label, r.latitude, r.longitude, r.usable,
        a.method, a.actor_id, a.issued_at, a.expires_at, s.origin as map_origin,
        p.enabled as place_enabled, p.verified_until as place_verified_until, p.latitude as place_latitude,
        p.longitude as place_longitude, p.label as place_label,
        (select array_agg(public.profile_language_key(alias)) from unnest(p.aliases) alias) as place_alias_keys
      from (
        select 'friends' as mode, * from public.friends_search_location_refs
        union all select 'dating' as mode, * from public.dating_search_location_refs
      ) r
      left join location_private.assertions a on a.mode = r.mode and a.id = r.id
      left join location_private.map_selections s on s.mode = r.mode and s.id = r.id
      left join location_private.places p on p.id = a.place_id
      order by r.mode, r.id`),
    friendsPreferences: await all('select user_id, revision, setup_started, preferences from public.friends_search_preferences order by user_id'),
    datingAggregates: await all('select user_id, profile_revision, search_revision, profile, search from public.dating_owner_aggregates order by user_id'),
    scoringSettings: await all('select user_id, revision, time_zone, show_availability from matching_private.scoring_settings order by user_id'),
    wallets: await all('select owner, balance, revision, owned, unlocks, positions, costs, undo, created_at from garden_private.wallets order by owner'),
    ledger: await all('select owner, key, amount, created_at from garden_private.ledger order by owner, key'),
    usageDays: await all('select user_id, day, seconds, profile_opens from usage_private.daily order by user_id, day'),
    presence: await all('select user_id, last_beat from usage_private.presence order by user_id'),
    reports: await all('select actor_id, request_id, id, target_id, reason, context, received_at from safety_private.reports order by id'),
    captions: await all('select user_id, image_sha, caption from photo_private.captions order by user_id, image_sha'),
    galleryCount: (await all<{ n: number }>('select count(*) as n from photo_private.photos'))[0]!.n,
    listings: await all(`
      select id, listing_type, title, description, category, starts_at, ends_at, location_name, address, city,
        latitude, longitude, image_url, status, source, external_id, source_url, last_synced_at,
        missed_sync_count, details_synced_at, created_at, updated_at
      from public.listings order by id`),
    sbengagedControl: (await all<OldSbengagedControl>(`
      select case when isfinite(cooldown_until) then cooldown_until end as cooldown_until, updated_at
      from ingestion_private.sbengaged_control`))[0] ?? null,
    photoLookups: await all('select listing_id, next_attempt_at, checked_at, outcome, attempts, failures, last_http_status from ingestion_private.sbengaged_photos order by listing_id'),
    ingestionRuns: await all(`
      select id, source, mode, status, window_starts_at, window_ends_at, started_at, finished_at, request_count,
        fetched_count, accepted_count, skipped_count, upserted_count, reset_count, missed_count,
        inactivated_count, deleted_count, error_summary
      from public.ingestion_runs order by started_at, id`),
    pushDevices: await all('select token, user_id, platform, created_at, last_seen_at from public.push_devices order by token'),
  }
}
