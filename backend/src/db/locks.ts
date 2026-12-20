import { sql } from 'drizzle-orm'
import type { Tx } from './index.js'

// What each open transaction holds, so that asking twice is free and asking in the wrong order
// fails at once instead of deadlocking under load. A savepoint is tracked on its own.
const held = new WeakMap<Tx, { pair: string | null, users: Set<string> }>()

function locksOf(tx: Tx) {
  let locks = held.get(tx)
  if (!locks) held.set(tx, locks = { pair: null, users: new Set() })
  return locks
}

const acquire = (tx: Tx, key: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)

/**
 * Serializes everything that decides something about a pair of users: connecting, blocking,
 * unblocking. Held until the transaction ends. It is the first lock a transaction takes, and a
 * transaction locks one pair only.
 */
export async function lockPair(tx: Tx, a: string, b: string) {
  const key = a < b ? `pair:${a}:${b}` : `pair:${b}:${a}`
  const locks = locksOf(tx)
  if (locks.pair === key) return
  if (locks.pair !== null) throw new Error('Lock order: a transaction locks one pair of users only.')
  if (locks.users.size > 0) throw new Error('Lock order: lock the pair before any user.')
  await acquire(tx, key)
  locks.pair = key
}

/**
 * Serializes work on each of the given users, such as counting against a quota or changing a
 * row that may not exist yet. Held until the transaction ends. A transaction names every user
 * it will lock in its first call, after `lockPair` if it needs both; the users are locked in
 * ascending order.
 */
export async function lockUsers(tx: Tx, ...userIds: string[]) {
  const locks = locksOf(tx)
  const missing = [...new Set(userIds)].filter(id => !locks.users.has(id)).sort()
  if (missing.length === 0) return
  if (locks.users.size > 0) throw new Error('Lock order: lock every user the transaction needs in one call.')
  for (const id of missing) {
    await acquire(tx, `user:${id}`)
    locks.users.add(id)
  }
}
