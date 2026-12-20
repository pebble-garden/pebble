import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import type { Db } from './index.js'

/**
 * Whether this instance reaches the database's leader: the one server that accepts writes. A
 * replica answers queries too, but every transaction on it is read-only. No answer within the
 * timeout counts as no.
 */
export function reachesLeader(db: Db, timeoutMs = 3_000): Promise<boolean> {
  const answer = db.execute<{ transaction_read_only: string }>(sql`show transaction_read_only`)
    .then(({ rows }) => rows[0]?.transaction_read_only === 'off', () => false)
  return Promise.race([answer, delay(timeoutMs, false, { ref: false })])
}
