import { sql } from 'drizzle-orm'
import { boolean, check, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core'
import { revision, updatedAt, userRef } from '../db/columns.js'
import { searchLocations } from '../locations/schema.js'

// Who a user wants to meet as a friend, and where. The row exists from the first save.
export const friendsPreferences = pgTable('friends_preferences', {
  userId: userRef().primaryKey(),
  revision: revision(),
  ageMin: smallint('age_min').notNull(),
  ageMax: smallint('age_max').notNull(),
  radiusMiles: smallint('radius_miles').notNull(),
  goals: text('goals').array().notNull().default(sql`'{}'`),
  // The area searched around. Cleared when that location is deleted, which leaves the user
  // without a search area until they choose another.
  searchLocationId: uuid('search_location_id').references(() => searchLocations.id, { onDelete: 'set null' }),
  // Set when the user first asks to be shown to others in Friends, and never cleared. Saving
  // preferences alone does not make someone discoverable.
  setupStarted: boolean('setup_started').notNull().default(false),
  updatedAt: updatedAt(),
}, table => [
  check('friends_preferences_revision_check', sql`${table.revision} >= 0`),
  check('friends_preferences_age_check', sql`${table.ageMin} between 18 and 99 and ${table.ageMax} between 18 and 99 and ${table.ageMin} <= ${table.ageMax}`),
  check('friends_preferences_radius_check', sql`${table.radiusMiles} between 1 and 100`),
  check('friends_preferences_goals_check', sql`cardinality(${table.goals}) <= 20`),
])
