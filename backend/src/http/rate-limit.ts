import { sql } from 'drizzle-orm'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../context.js'
import type { Queryable } from '../db/index.js'
import { tooManyRequests } from './errors.js'
import { rateLimits } from './schema.js'

export interface Limit {
  /** Distinguishes counters, e.g. `auth.credentials`. */
  name: string
  max: number
  windowSeconds: number
}

/**
 * Counts one hit against `key` in a fixed window stored in Postgres, so the limit holds across
 * instances. Returns null when the hit fits, otherwise the seconds left until the window ends.
 */
export async function take(db: Queryable, limit: Limit, key: string): Promise<number | null> {
  const expired = sql`${rateLimits.windowStart} <= now() - make_interval(secs => ${limit.windowSeconds})`
  const [row] = await db.insert(rateLimits)
    .values({ key: `${limit.name}:${key}`, windowStart: sql`now()`, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${expired} then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({ count: rateLimits.count, windowStart: rateLimits.windowStart })
  if (row!.count <= limit.max) return null
  return Math.max(1, Math.ceil(limit.windowSeconds - (Date.now() - row!.windowStart.getTime()) / 1000))
}

/** Like `take`, but throws 429 when the window is full. */
export async function hit(db: Queryable, limit: Limit, key: string) {
  const retryAfterSeconds = await take(db, limit, key)
  if (retryAfterSeconds !== null) throw tooManyRequests(retryAfterSeconds)
}

/** Deletes windows that ended long ago. Run periodically. */
export async function pruneRateLimits(db: Queryable) {
  await db.delete(rateLimits).where(sql`${rateLimits.windowStart} < now() - interval '2 days'`)
}

/**
 * Route middleware that counts each request against `limit` and answers 429 `rate_limited` once
 * the window is full. `'user'` counts per signed-in user and goes after `requireUser`; `'ip'`
 * counts per client address and suits routes that take no session.
 */
export function rateLimit(limit: Limit, by: 'user' | 'ip' = 'user') {
  return createMiddleware<AppEnv>(async (c, next) => {
    await hit(c.var.deps.db, limit, by === 'user' ? c.var.user.id : c.var.clientIp)
    await next()
  })
}
