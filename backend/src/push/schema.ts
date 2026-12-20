import { sql } from 'drizzle-orm'
import { bigint, check, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core'
import { createdAt, timestamptz, userRef } from '../db/columns.js'

// A device that asked for push notifications. A token belongs to the account that registered it
// last.
export const pushDevices = pgTable('push_devices', {
  token: text('token').primaryKey(),
  userId: userRef(),
  platform: text('platform').notNull().default('android'),
  createdAt: createdAt(),
  lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
}, table => [
  index('push_devices_user_index').on(table.userId),
  check('push_devices_token_check', sql`char_length(${table.token}) between 20 and 4096`),
  check('push_devices_platform_check', sql`${table.platform} in ('android', 'ios')`),
])

// Notifications waiting to be sent. Rows are added by `notifyUser` in `push/outbox.ts` and
// claimed, sent and pruned by the dispatcher.
export const pushOutbox = pgTable('push_outbox', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: userRef(),
  kind: text('kind').notNull(),
  // What the notification is about, so that one thing alerts a user once: the conversation id
  // for a message, empty for the kinds that have no subject.
  ref: text('ref').notNull().default(''),
  createdAt: createdAt(),
  attempts: integer('attempts').notNull().default(0),
  // A dispatcher that claimed the row has until then to send it.
  claimedUntil: timestamptz('claimed_until'),
  sentAt: timestamptz('sent_at'),
}, table => [
  // One unsent notification per user, kind and subject.
  uniqueIndex('push_outbox_pending_index').on(table.userId, table.kind, table.ref).where(sql`${table.sentAt} is null`),
  index('push_outbox_unsent_index').on(table.id).where(sql`${table.sentAt} is null`),
  check('push_outbox_kind_check', sql`${table.kind} in ('message', 'connection_request', 'connection_accepted')`),
])
