import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { users } from '../auth/schema.js'
import { timestamptz } from '../db/columns.js'

// A report one user filed about another. It is evidence for moderation, so it outlives both
// accounts: deleting the reporter's account clears `reporter_id` and keeps the row, and
// `target_id` is a bare id with no foreign key, so the row also stays when the reported account
// is deleted.
export const reports = pgTable('reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  // The client's id for this report. Sending the same report again returns the first receipt.
  requestId: uuid('request_id').notNull(),
  targetId: uuid('target_id').notNull(),
  reason: text('reason').notNull(),
  context: text('context').notNull(),
  receivedAt: timestamptz('received_at').notNull().defaultNow(),
}, table => [
  uniqueIndex('reports_reporter_request_index').on(table.reporterId, table.requestId),
  // Counts a reporter's recent reports for the hourly and daily limits.
  index('reports_reporter_received_index').on(table.reporterId, table.receivedAt),
  check('reports_reason_check', sql`${table.reason} in ('Harassment', 'Inappropriate content', 'Impersonation', 'Safety concern', 'Other')`),
  check('reports_context_check', sql`char_length(${table.context}) <= 1000`),
  check('reports_not_self_check', sql`${table.reporterId} <> ${table.targetId}`),
])
