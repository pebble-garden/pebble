import { sql } from 'drizzle-orm'
import { boolean, check, pgTable } from 'drizzle-orm/pg-core'
import { revision, updatedAt, userRef } from '../db/columns.js'

// Every switch a user can set, one row per user, written the first time they change one. A user
// without a row has the defaults below; `rules/discovery.ts` reads it that way.
export const settings = pgTable('settings', {
  userId: userRef().primaryKey(),
  revision: revision(),
  // Master switches. `discoverable` off hides the user from Friends and Dating whatever the
  // per-mode switches say; `notifications` off silences every category below it.
  notifications: boolean('notifications').notNull().default(true),
  availability: boolean('availability').notNull().default(true),
  discoverable: boolean('discoverable').notNull().default(true),
  // Whether the app may use the device's position to suggest a search area.
  location: boolean('location').notNull().default(false),
  // Notification categories.
  messages: boolean('messages').notNull().default(false),
  plans: boolean('plans').notNull().default(false),
  matches: boolean('matches').notNull().default(false),
  // Per-mode discovery switches.
  friendsDiscovery: boolean('friends_discovery').notNull().default(true),
  datingDiscovery: boolean('dating_discovery').notNull().default(true),
  updatedAt: updatedAt(),
}, table => [
  check('settings_revision_check', sql`${table.revision} >= 0`),
])
