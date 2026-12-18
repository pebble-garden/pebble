import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, geographyPoint, timestamptz, updatedAt } from '../db/columns.js'

// A campus event taken from an outside source. Ids are stable for the life of the event: chat
// messages link to `/events/<id>`.
export const events = pgTable('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  description: text('description'),
  category: text('category'),
  startsAt: timestamptz('starts_at'),
  endsAt: timestamptz('ends_at'),
  locationName: text('location_name'),
  address: text('address'),
  city: text('city'),
  // Null when the source gives no coordinates.
  location: geographyPoint('location'),
  imageUrl: text('image_url'),
  status: text('status').notNull().default('active'),
  // Where the event came from and the source's own id for it.
  source: text('source').notNull(),
  externalId: text('external_id').notNull(),
  sourceUrl: text('source_url'),
  lastSyncedAt: timestamptz('last_synced_at'),
  // Full syncs in a row that did not list the event. At two it is marked inactive.
  missedSyncCount: integer('missed_sync_count').notNull().default(0),
  // When the event's photo was last looked up.
  detailsSyncedAt: timestamptz('details_synced_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [
  uniqueIndex('events_source_external_id_index').on(table.source, table.externalId),
  // The directory and event picks list upcoming events by status and start.
  index('events_status_starts_at_index').on(table.status, table.startsAt),
  index('events_location_index').using('gist', table.location),
  check('events_title_check', sql`${table.title} ~ '\\S'`),
  check('events_source_check', sql`${table.source} ~ '\\S' and ${table.externalId} ~ '\\S'`),
  check('events_status_check', sql`${table.status} in ('active', 'inactive', 'offsale', 'cancelled', 'postponed', 'rescheduled')`),
  check('events_end_check', sql`${table.endsAt} >= ${table.startsAt}`),
  check('events_missed_sync_count_check', sql`${table.missedSyncCount} >= 0`),
])

// Per-source ingestion state. A source that answered with a rate limit is left alone until
// `cooldown_until`.
export const eventSources = pgTable('event_sources', {
  source: text('source').primaryKey(),
  cooldownUntil: timestamptz('cooldown_until'),
  updatedAt: updatedAt(),
})

// The photo lookup for one event: when to try next and how the last try went.
export const eventPhotoLookups = pgTable('event_photo_lookups', {
  eventId: uuid('event_id').primaryKey().references(() => events.id, { onDelete: 'cascade' }),
  nextAttemptAt: timestamptz('next_attempt_at').notNull().defaultNow(),
  checkedAt: timestamptz('checked_at'),
  outcome: text('outcome').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  failures: integer('failures').notNull().default(0),
  lastHttpStatus: integer('last_http_status'),
}, table => [
  index('event_photo_lookups_next_attempt_index').on(table.nextAttemptAt),
  check('event_photo_lookups_outcome_check', sql`${table.outcome} in ('pending', 'photo', 'no_photo', 'unavailable', 'failed', 'rate_limited')`),
])

// A log of ingestion runs, for the people operating the service.
export const ingestionRuns = pgTable('ingestion_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  source: text('source').notNull(),
  mode: text('mode').notNull(),
  status: text('status').notNull().default('running'),
  windowStartsAt: timestamptz('window_starts_at'),
  windowEndsAt: timestamptz('window_ends_at'),
  startedAt: timestamptz('started_at').notNull().defaultNow(),
  finishedAt: timestamptz('finished_at'),
  requestCount: integer('request_count').notNull().default(0),
  fetchedCount: integer('fetched_count').notNull().default(0),
  acceptedCount: integer('accepted_count').notNull().default(0),
  skippedCount: integer('skipped_count').notNull().default(0),
  upsertedCount: integer('upserted_count').notNull().default(0),
  resetCount: integer('reset_count').notNull().default(0),
  missedCount: integer('missed_count').notNull().default(0),
  inactivatedCount: integer('inactivated_count').notNull().default(0),
  deletedCount: integer('deleted_count').notNull().default(0),
  errorSummary: jsonb('error_summary').$type<unknown[]>().notNull().default([]),
}, table => [
  index('ingestion_runs_source_started_index').on(table.source, table.startedAt.desc()),
  check('ingestion_runs_mode_check', sql`${table.mode} in ('smoke', 'full')`),
  check('ingestion_runs_status_check', sql`${table.status} in ('running', 'completed', 'partial', 'failed')`),
  check('ingestion_runs_finished_check', sql`${table.finishedAt} >= ${table.startedAt}`),
])
