import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { conflict } from './errors.js'
import { idempotencyKeys } from './schema.js'

/** What a request id answers when it was already used for something else. */
export const requestConflict = () => conflict('request_conflict', 'This request id was already used for a different request.')

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, canonical(item)]))
}

/** SHA-256 of a command, the same for two commands that are equal as JSON whatever their key order. */
export function fingerprint(command: unknown) {
  return createHash('sha256').update(JSON.stringify(canonical(command))).digest('hex')
}

/**
 * Records that the user sent `command` under `requestId`, for commands that create no row of
 * their own to carry the id. Returns `'new'` the first time and `'replay'` when the same
 * command was recorded before: the caller then skips the change and answers with the current
 * state. The same id with a different command is 409 `request_conflict`.
 *
 * Call it in the transaction that applies the command, so that the record exists if and only if
 * the command was applied. `scope` names the kind of command, such as `garden` or `photos`.
 */
export async function claimRequest(db: Queryable, request: { userId: string, scope: string, requestId: string, command: unknown }): Promise<'new' | 'replay'> {
  const { userId, scope, requestId } = request
  const hash = fingerprint(request.command)
  // A concurrent request with the same id waits here until the first one commits or rolls back.
  const inserted = await db.insert(idempotencyKeys).values({ userId, scope, requestId, fingerprint: hash })
    .onConflictDoNothing().returning({ requestId: idempotencyKeys.requestId })
  if (inserted.length > 0) return 'new'
  const [recorded] = await db.select({ fingerprint: idempotencyKeys.fingerprint }).from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.scope, scope), eq(idempotencyKeys.requestId, requestId)))
  if (recorded?.fingerprint !== hash) throw requestConflict()
  return 'replay'
}

/** Deletes records too old for a client to still be retrying. Run periodically. */
export async function pruneIdempotencyKeys(db: Queryable) {
  await db.delete(idempotencyKeys).where(sql`${idempotencyKeys.createdAt} < now() - interval '30 days'`)
}
