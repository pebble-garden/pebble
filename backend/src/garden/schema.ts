import { sql } from 'drizzle-orm'
import { check, integer, jsonb, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core'
import { createdAt, revision, userRef } from '../db/columns.js'

export interface GardenPosition {
  x: number
  y: number
}

/** What `undo` puts back: the Garden as it was before one build, remove, reset or move. */
export interface GardenSnapshot {
  owned: string[]
  positions: Record<string, GardenPosition>
  costs: Record<string, number>
}

// One Garden per user, written by their first command; until then they have the defaults below.
// Item ids refer to the catalog in `garden/catalog.ts`.
export const gardenWallets = pgTable('garden_wallets', {
  userId: userRef().primaryKey(),
  balance: integer('balance').notNull().default(300),
  revision: revision(),
  // Placed items, oldest first.
  owned: text('owned').array().notNull().default(sql`'{}'`),
  // Geodes opened so far. Placing an opened geode is free.
  unlocks: text('unlocks').array().notNull().default(sql`'{}'`),
  positions: jsonb('positions').$type<Record<string, GardenPosition>>().notNull().default({}),
  // What each placed item cost, which is what removing it refunds.
  costs: jsonb('costs').$type<Record<string, number>>().notNull().default({}),
  // At most 20 snapshots, oldest first.
  undo: jsonb('undo').$type<GardenSnapshot[]>().notNull().default([]),
  createdAt: createdAt(),
}, table => [
  check('garden_wallets_balance_check', sql`${table.balance} between 0 and 1000000`),
  check('garden_wallets_revision_check', sql`${table.revision} >= 0`),
])

// Every change to a balance, keyed so that a reward can be paid only once: `welcome`,
// `daily:<date>`, `weekly:<monday>`, `profile`, `connection:<user id>`, `touch:<monday>`,
// `action:<request id>`.
export const gardenLedger = pgTable('garden_ledger', {
  userId: uuid('user_id').notNull().references(() => gardenWallets.userId, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  amount: integer('amount').notNull(),
  createdAt: createdAt(),
}, table => [
  primaryKey({ columns: [table.userId, table.key] }),
])
