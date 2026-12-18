import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, userRef } from '../db/columns.js'

// The one chat between two users, stored with the smaller id in `user_a`. It is created when
// the two first connect and kept when they disconnect, so reconnecting brings the history back.
// It is shown only while the two have an accepted connection (`rules/connections.ts`).
//
// A conversation and its messages are deleted with either account: once one of the two is gone
// the other can never be connected to them again, so nobody could read it.
export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userA: userRef('user_a'),
  userB: userRef('user_b'),
  // The `seq` of the newest message. Sending locks this row to assign the next one.
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
  createdAt: createdAt(),
}, table => [
  uniqueIndex('conversations_pair_index').on(table.userA, table.userB),
  index('conversations_user_b_index').on(table.userB),
  check('conversations_order_check', sql`${table.userA} < ${table.userB}`),
  check('conversations_last_seq_check', sql`${table.lastSeq} >= 0`),
])

// Each participant's place in a conversation: exactly two rows per conversation, written when
// it is created.
export const conversationParticipants = pgTable('conversation_participants', {
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  userId: userRef(),
  // The newest message this user has read. Only ever grows, and never past `last_seq`.
  lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
}, table => [
  primaryKey({ columns: [table.conversationId, table.userId] }),
  index('conversation_participants_user_index').on(table.userId),
  check('conversation_participants_last_read_seq_check', sql`${table.lastReadSeq} >= 0`),
])

export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  // Position in the conversation: 1, 2, 3, … with no gaps.
  seq: bigint('seq', { mode: 'number' }).notNull(),
  senderId: uuid('sender_id').notNull(),
  body: text('body').notNull(),
  // The client's id for this message. Sending it again returns the first message.
  clientRequestId: uuid('client_request_id').notNull(),
  createdAt: createdAt(),
}, table => [
  // Only a participant can be a sender.
  foreignKey({
    name: 'messages_sender_fk',
    columns: [table.conversationId, table.senderId],
    foreignColumns: [conversationParticipants.conversationId, conversationParticipants.userId],
  }).onDelete('cascade'),
  uniqueIndex('messages_conversation_seq_index').on(table.conversationId, table.seq),
  uniqueIndex('messages_sender_request_index').on(table.senderId, table.clientRequestId),
  check('messages_seq_check', sql`${table.seq} > 0`),
  check('messages_body_check', sql`char_length(${table.body}) between 1 and 2000 and ${table.body} ~ '\\S'`),
])
