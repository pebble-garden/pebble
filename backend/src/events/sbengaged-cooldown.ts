import { eq, sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { eventSources } from './schema.js'

// SB Engaged sometimes answers that it is asked too much. From then until the time it names,
// neither the sync nor the photo lookups ask it anything.

/** The `source` of every event that comes from SB Engaged. */
export const SBENGAGED = 'sbengaged'

/** Whether SB Engaged has asked to be left alone until a time that is still ahead of `now`. */
export async function coolingDown(db: Queryable, now: Date) {
  const [row] = await db.select({ until: eventSources.cooldownUntil }).from(eventSources).where(eq(eventSources.source, SBENGAGED))
  return Boolean(row?.until && row.until > now)
}

/** Leaves SB Engaged alone for `seconds` from `now`. A cooldown that already runs longer stays. */
export async function coolDown(db: Queryable, now: Date, seconds: number) {
  await db.insert(eventSources)
    .values({ source: SBENGAGED, cooldownUntil: new Date(now.getTime() + seconds * 1000) })
    .onConflictDoUpdate({
      target: eventSources.source,
      set: { cooldownUntil: sql`greatest(${eventSources.cooldownUntil}, excluded.cooldown_until)`, updatedAt: sql`now()` },
    })
}
