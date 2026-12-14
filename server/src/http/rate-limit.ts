import { sql } from 'kysely'
import type { Queryable } from '../db/index.js'
import { tooManyRequests } from './errors.js'

export interface Limit {
  /** Distinguishes counters, e.g. `auth.signin`. */
  name: string
  max: number
  windowSeconds: number
}

/**
 * Counts one hit against `key` in a fixed window stored in Postgres, so the limit holds across
 * instances. Throws 429 when the window is full.
 */
export async function hit(db: Queryable, limit: Limit, key: string) {
  const result = await sql<{ count: number, window_start: Date }>`
    insert into rate_limits as r (key, window_start, count)
    values (${`${limit.name}:${key}`}, now(), 1)
    on conflict (key) do update set
      count = case when r.window_start <= now() - make_interval(secs => ${limit.windowSeconds}) then 1 else r.count + 1 end,
      window_start = case when r.window_start <= now() - make_interval(secs => ${limit.windowSeconds}) then now() else r.window_start end
    returning count, window_start
  `.execute(db)
  const row = result.rows[0]!
  if (row.count > limit.max) {
    const retryAfter = limit.windowSeconds - (Date.now() - row.window_start.getTime()) / 1000
    throw tooManyRequests(retryAfter)
  }
}

/** Deletes windows that ended long ago. Run periodically. */
export async function pruneRateLimits(db: Queryable) {
  await sql`delete from rate_limits where window_start < now() - interval '2 days'`.execute(db)
}
