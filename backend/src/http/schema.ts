import { sql } from 'drizzle-orm'
import { check, index, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createdAt, userRef } from '../db/columns.js'

/** Fixed-window counters shared by every API instance. */
export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
  count: integer('count').notNull(),
})

/**
 * The commands a client has already sent, for commands that change something without creating
 * a row of their own (see "Idempotent requests" in backend/README.md). `fingerprint` is a
 * SHA-256 of the command, so a repeat is told apart from a different command with the same id.
 */
export const idempotencyKeys = pgTable('idempotency_keys', {
  userId: userRef(),
  scope: text('scope').notNull(),
  requestId: uuid('request_id').notNull(),
  fingerprint: text('fingerprint').notNull(),
  createdAt: createdAt(),
}, table => [
  primaryKey({ columns: [table.userId, table.scope, table.requestId] }),
  // The prune job deletes by age.
  index('idempotency_keys_created_at_index').on(table.createdAt),
  check('idempotency_keys_fingerprint_check', sql`${table.fingerprint} ~ '^[0-9a-f]{64}$'`),
])
