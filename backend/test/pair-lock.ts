import { sql } from 'drizzle-orm'
import { lockPair } from '../src/db/locks.js'
import type { TestUser } from './fixtures.js'
import type { createHarness } from './harness.js'

const GIVE_UP_AFTER_MS = 5_000

/**
 * Runs `work` while another transaction holds the lock of the two users' pair, as a request that
 * decides something about them does. `waited` tells whether the work queued for that lock
 * instead of going ahead; the lock is released as soon as that is known, and the work's result
 * is returned with it.
 *
 * Two requests sent at the same moment usually run one after the other anyway, so they cannot
 * show that a lock is taken. This does.
 */
export async function whilePairIsLocked<T>(h: ReturnType<typeof createHarness>, a: TestUser, b: TestUser, work: () => Promise<T>) {
  let finished = false
  let waited = false
  let running!: Promise<T>
  await h.db.transaction(async tx => {
    await lockPair(tx, a.id, b.id)
    running = work().finally(() => { finished = true })
    const deadline = Date.now() + GIVE_UP_AFTER_MS
    while (!finished && !waited && Date.now() < deadline) {
      // Test files run one at a time in this database, so a lock nobody has been granted is the work's.
      const { rows } = await tx.execute<{ waiting: number }>(sql`
        select count(*)::int as waiting from pg_locks
        where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())`)
      waited = rows[0]!.waiting > 0
      if (!waited) await new Promise(resolve => setTimeout(resolve, 5))
    }
  })
  return { waited, result: await running }
}
