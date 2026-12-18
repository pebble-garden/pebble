import { and, eq, gt, isNull, lt, lte, or, sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { sessions, users, verifications } from './schema.js'

/** Which of the given sessions still exist, have not expired, and belong to a user who is not banned. */
export async function liveSessionIds(db: Queryable, ids: string[]) {
  if (ids.length === 0) return new Set<string>()
  const rows = await db.select({ id: sessions.id }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(
      sql`${sessions.id} = any(${sql.param(ids)}::uuid[])`,
      gt(sessions.expiresAt, sql`now()`),
      or(isNull(users.bannedUntil), lte(users.bannedUntil, sql`now()`)),
    ))
  return new Set(rows.map(row => row.id))
}

/** Deletes a user. Their sessions and sign-in methods go with the row, so they are signed out everywhere. */
export async function deleteUser(db: Queryable, userId: string) {
  await db.delete(users).where(eq(users.id, userId))
}

/** Deletes expired sessions and link tokens. Run periodically. */
export async function pruneAuth(db: Queryable) {
  await db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`))
  await db.delete(verifications).where(lt(verifications.expiresAt, sql`now()`))
}
