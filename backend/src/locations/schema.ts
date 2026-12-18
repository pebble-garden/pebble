import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, geographyPoint, timestamptz, userRef } from '../db/columns.js'

// An area a user chose to search around, for one mode. Friends and Dating preferences point at
// a row here; the row's label and position are the only copy. Whether one is usable right now is
// decided by `rules/location.ts`.
export const searchLocations = pgTable('search_locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userRef(),
  mode: text('mode').notNull(),
  // How the user picked it: searched for a place, dropped a pin, or started from the device's position.
  origin: text('origin').notNull(),
  // The neighbourhood or town shown to the user and to nobody else.
  areaLabel: text('area_label').notNull(),
  location: geographyPoint('location').notNull(),
  // The client's id for the choice. Confirming the same choice again returns the first row.
  requestId: uuid('request_id'),
  createdAt: createdAt(),
  // Null when the choice does not expire.
  expiresAt: timestamptz('expires_at'),
}, table => [
  uniqueIndex('search_locations_user_request_index').on(table.userId, table.requestId),
  index('search_locations_location_index').using('gist', table.location),
  // The purge job deletes what has expired.
  index('search_locations_expires_at_index').on(table.expiresAt),
  check('search_locations_mode_check', sql`${table.mode} in ('friends', 'dating')`),
  check('search_locations_origin_check', sql`${table.origin} in ('place-search', 'map-pin', 'device-assisted')`),
  check('search_locations_area_label_check', sql`char_length(${table.areaLabel}) between 1 and 120 and ${table.areaLabel} ~ '\\S'`),
  check('search_locations_expires_at_check', sql`${table.expiresAt} > ${table.createdAt}`),
])
