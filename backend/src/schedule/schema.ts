import { sql } from 'drizzle-orm'
import { bigint, boolean, check, pgTable, smallint, text, time, uniqueIndex } from 'drizzle-orm/pg-core'
import { createdAt, revision, userRef } from '../db/columns.js'

// The time zone a user's free times are in, and whether a shared free time may be shown on
// their card. The row exists from the first save.
export const scheduleSettings = pgTable('schedule_settings', {
  userId: userRef().primaryKey(),
  revision: revision(),
  // An IANA zone name, or null until the user's device has reported one.
  timeZone: text('time_zone'),
  showAvailability: boolean('show_availability').notNull().default(false),
}, table => [
  check('schedule_settings_revision_check', sql`${table.revision} >= 0`),
  check('schedule_settings_time_zone_check', sql`char_length(${table.timeZone}) between 1 and 100`),
])

// When a user is usually free, as weekly windows in their own time zone. Windows of one user
// on one day do not overlap; the service that replaces the list checks that.
export const availabilityWindows = pgTable('availability_windows', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: userRef(),
  // 0 is Sunday.
  dayOfWeek: smallint('day_of_week').notNull(),
  startTime: time('start_time').notNull(),
  // May be 24:00:00, the end of the day.
  endTime: time('end_time').notNull(),
  createdAt: createdAt(),
}, table => [
  uniqueIndex('availability_windows_user_start_index').on(table.userId, table.dayOfWeek, table.startTime),
  check('availability_windows_day_check', sql`${table.dayOfWeek} between 0 and 6`),
  check('availability_windows_order_check', sql`${table.startTime} < ${table.endTime}`),
])
