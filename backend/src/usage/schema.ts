import { sql } from 'drizzle-orm'
import { check, date, index, integer, pgTable, primaryKey } from 'drizzle-orm/pg-core'
import { timestamptz, userRef } from '../db/columns.js'

// Time spent in the app and profiles opened, per user and UTC day.
export const usageDays = pgTable('usage_days', {
  userId: userRef(),
  day: date('day').notNull(),
  seconds: integer('seconds').notNull().default(0),
  profileOpens: integer('profile_opens').notNull().default(0),
}, table => [
  primaryKey({ columns: [table.userId, table.day] }),
  // The dashboard sums across users by day.
  index('usage_days_day_index').on(table.day),
  check('usage_days_seconds_check', sql`${table.seconds} between 0 and 86400`),
  check('usage_days_profile_opens_check', sql`${table.profileOpens} >= 0`),
])

// When each user's app last reported being open.
export const usagePresence = pgTable('usage_presence', {
  userId: userRef().primaryKey(),
  lastBeat: timestamptz('last_beat').notNull(),
})
