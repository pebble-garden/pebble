import { sql } from 'drizzle-orm'
import { bigint, check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { users } from '../auth/schema.js'
import { createdAt, timestamptz, userRef } from '../db/columns.js'

// At most one row per pair of users, stored with the smaller id in `user_a`. No row means the
// two are not connected; declining, cancelling and disconnecting delete the row. Requests,
// accepts and revocations are written by `rules/connections.ts`, for every module alike.
export const connections = pgTable('connections', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userA: userRef('user_a'),
  userB: userRef('user_b'),
  status: text('status').notNull().default('pending'),
  initiatedBy: uuid('initiated_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // Where the relationship began. Null on connections made before modes were recorded.
  mode: text('mode'),
  // Set when either user blocks the other. From then on the connection counts as absent for
  // both, also after an unblock, until one of them sends a new request, which starts it over.
  revokedAt: timestamptz('revoked_at'),
  createdAt: createdAt(),
  respondedAt: timestamptz('responded_at'),
}, table => [
  uniqueIndex('connections_pair_index').on(table.userA, table.userB),
  index('connections_user_b_index').on(table.userB),
  check('connections_order_check', sql`${table.userA} < ${table.userB}`),
  check('connections_status_check', sql`${table.status} in ('pending', 'accepted')`),
  check('connections_initiator_check', sql`${table.initiatedBy} in (${table.userA}, ${table.userB})`),
  check('connections_mode_check', sql`${table.mode} in ('friends', 'dating')`),
])

// One row per connection request a user sent, kept after the request is cancelled or declined
// so the daily allowance cannot be refilled that way. Only the last 24 hours matter.
export const sentConnectionRequests = pgTable('sent_connection_requests', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: userRef(),
  createdAt: createdAt(),
}, table => [
  index('sent_connection_requests_user_created_index').on(table.userId, table.createdAt),
])
