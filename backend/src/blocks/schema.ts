import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey } from 'drizzle-orm/pg-core'
import { createdAt, userRef } from '../db/columns.js'

// `blocker_id` has blocked `blocked_id`. A block in either direction cuts the two off from each
// other everywhere (see `rules/blocks.ts`). Unblocking deletes the row.
export const blocks = pgTable('blocks', {
  blockerId: userRef('blocker_id'),
  blockedId: userRef('blocked_id'),
  createdAt: createdAt(),
}, table => [
  primaryKey({ columns: [table.blockerId, table.blockedId] }),
  // Finds the people who blocked a user; the primary key finds the people a user blocked.
  index('blocks_blocked_id_index').on(table.blockedId),
  check('blocks_not_self_check', sql`${table.blockerId} <> ${table.blockedId}`),
])
