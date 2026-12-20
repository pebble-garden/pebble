import { sql } from 'drizzle-orm'
import { boolean, check, pgTable, smallint, text, uuid } from 'drizzle-orm/pg-core'
import { revision, updatedAt, userRef } from '../db/columns.js'
import { searchLocations } from '../locations/schema.js'

// A user's Dating details and who they want to meet. The row exists from the first save.
export const datingProfiles = pgTable('dating_profiles', {
  userId: userRef().primaryKey(),
  revision: revision(),
  // The owner's own words; empty until chosen.
  gender: text('gender').notNull().default(''),
  sexuality: text('sexuality').notNull().default(''),
  intent: text('intent').notNull().default(''),
  style: text('style').notNull().default(''),
  heightInches: smallint('height_inches'),
  showGender: boolean('show_gender').notNull().default(false),
  showSexuality: boolean('show_sexuality').notNull().default(false),
  showHeight: boolean('show_height').notNull().default(false),
  // Who the owner said they want to meet, when gender and sexuality do not settle it.
  clarifiedTargets: text('clarified_targets').array().notNull().default(sql`'{}'`),
  // Who the owner is shown to and shown, worked out from the four columns above by
  // `datingTargetColumns` in `rules/dating.ts` on every save: either anyone, or the listed genders.
  targetsAnyone: boolean('targets_anyone').notNull().default(false),
  targetGenders: text('target_genders').array().notNull().default(sql`'{}'`),
  // The owner's choice to take part. Whether they are actually shown is `rules/dating.ts`.
  enabled: boolean('enabled').notNull().default(false),
  // The search, all null until one is saved.
  ageMin: smallint('age_min'),
  ageMax: smallint('age_max'),
  radiusMiles: smallint('radius_miles'),
  // Cleared when that location is deleted, which leaves the user without a search area.
  searchLocationId: uuid('search_location_id').references(() => searchLocations.id, { onDelete: 'set null' }),
  updatedAt: updatedAt(),
}, table => [
  check('dating_profiles_revision_check', sql`${table.revision} >= 0`),
  check('dating_profiles_labels_check', sql`char_length(${table.gender}) <= 120 and char_length(${table.sexuality}) <= 120`),
  check('dating_profiles_intent_check', sql`${table.intent} in ('', 'Long-term relationship', 'Long-term, open to short', 'Short-term, open to long', 'Something casual', 'Still figuring it out')`),
  check('dating_profiles_style_check', sql`${table.style} in ('', 'Monogamy', 'Non-monogamy', 'Exploring my relationship style')`),
  check('dating_profiles_height_check', sql`${table.heightInches} between 24 and 107`),
  check('dating_profiles_clarified_targets_check', sql`cardinality(${table.clarifiedTargets}) <= 4`),
  check('dating_profiles_search_check', sql`(${table.ageMin} is null and ${table.ageMax} is null and ${table.radiusMiles} is null and ${table.searchLocationId} is null) or (${table.ageMin} between 18 and 99 and ${table.ageMax} between 18 and 99 and ${table.ageMin} <= ${table.ageMax} and ${table.radiusMiles} between 1 and 100)`),
])
