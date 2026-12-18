import { and, desc, eq, gt, isNull, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { ConnectionState } from '../../../shared/connections.js'
import { connections, sentConnectionRequests } from '../connections/schema.js'
import type { Deps } from '../context.js'
import { conversationParticipants, conversations } from '../conversations/schema.js'
import type { Queryable, Tx } from '../db/index.js'
import { lockPair, lockUsers } from '../db/locks.js'
import { ApiError, badRequest, conflict, forbidden } from '../http/errors.js'
import { notifyUser } from '../push/outbox.js'
import { notBlocked } from './blocks.js'
import { datingPairAllowed } from './dating.js'
import { discoverable } from './discovery.js'
import { friendsPairAllowed } from './friends.js'
import type { DiscoveryMode } from './location.js'
import { holds, ref, type UserRef } from './sql.js'

// The life of a connection between two people:
//
//   nothing ──request──▶ pending ──the other one requests or accepts──▶ accepted
//
// Declining, cancelling and disconnecting delete the row, which the connections module does.
// A block revokes the row: from then on it counts as absent for both, also after an unblock,
// and the next request starts it over.

/** How many requests one user may send in any 24 hours. Accepting does not count. */
export const REQUEST_LIMIT = 10

const pairIs = (table: Record<'userA' | 'userB', SQLWrapper>, a: UserRef, b: UserRef) =>
  sql`${table.userA} = least(${ref(a)}, ${ref(b)}) and ${table.userB} = greatest(${ref(a)}, ${ref(b)})`

/**
 * Whether a `connections` row still stands: not revoked, and no block between its two users.
 * A filter for queries on `connections`; a row that fails it is treated as if it were not there.
 */
export const liveConnection: SQL<boolean> = sql`(${connections.revokedAt} is null and ${notBlocked(connections.userA, connections.userB)})`

/**
 * Whether two people are connected and may reach each other: an accepted connection that still
 * stands. Messaging, typing, read receipts and everything else between contacts require it.
 */
export function contactAllowed(a: UserRef, b: UserRef): SQL<boolean> {
  const c = alias(connections, 'contact')
  return sql`(exists (select 1 from ${connections} as ${c} where ${pairIs(c, a, b)} and ${c.status} = 'accepted' and ${c.revokedAt} is null) and ${notBlocked(a, b)})`
}

/** Whether a request between two people is waiting for an answer, in either direction. */
export function requestPending(a: UserRef, b: UserRef): SQL<boolean> {
  const c = alias(connections, 'pending_request')
  return sql`(exists (select 1 from ${connections} as ${c} where ${pairIs(c, a, b)} and ${c.status} = 'pending' and ${c.revokedAt} is null) and ${notBlocked(a, b)})`
}

export const isContactAllowed = (db: Queryable, a: string, b: string) => holds(db, contactAllowed(a, b))

/** The connection between two people as `actorId` sees it, with the chat once they are connected. */
export async function connectionState(db: Queryable, actorId: string, otherId: string): Promise<ConnectionState> {
  const [row] = await db.select({ status: connections.status, initiatedBy: connections.initiatedBy, conversationId: conversations.id })
    .from(connections)
    .leftJoin(conversations, and(eq(conversations.userA, connections.userA), eq(conversations.userB, connections.userB)))
    .where(and(pairIs(connections, actorId, otherId), liveConnection))
  if (!row) return { status: 'none', conversationId: null }
  if (row.status === 'accepted') return { status: 'connected', conversationId: row.conversationId }
  return { status: row.initiatedBy === actorId ? 'sent' : 'incoming', conversationId: null }
}

/**
 * How much of the request limit a user has left. `availableAt` is null while requests remain,
 * otherwise the moment the oldest request that counts drops out of the 24 hours.
 */
export async function requestAllowance(db: Queryable, userId: string) {
  const recent = and(eq(sentConnectionRequests.userId, userId), gt(sentConnectionRequests.createdAt, sql`now() - interval '24 hours'`))
  const [counted] = await db.select({ used: sql<number>`count(*)::int` }).from(sentConnectionRequests).where(recent)
  const used = counted!.used
  let availableAt: Date | null = null
  if (used >= REQUEST_LIMIT) {
    const [deciding] = await db.select({ createdAt: sentConnectionRequests.createdAt }).from(sentConnectionRequests).where(recent)
      .orderBy(desc(sentConnectionRequests.createdAt), desc(sentConnectionRequests.id)).offset(REQUEST_LIMIT - 1).limit(1)
    availableAt = new Date(deciding!.createdAt.getTime() + 24 * 60 * 60 * 1000)
  }
  return { limit: REQUEST_LIMIT, used, remaining: Math.max(0, REQUEST_LIMIT - used), availableAt }
}

const unavailable = () => forbidden('connection_unavailable', 'You cannot connect with this person right now.')

async function accept(deps: Pick<Deps, 'realtime'>, tx: Tx, connection: typeof connections.$inferSelect, actorId: string): Promise<ConnectionState> {
  const { userA, userB } = connection
  await tx.update(connections).set({ status: 'accepted', respondedAt: sql`now()` }).where(eq(connections.id, connection.id))
  // The chat of a pair who were connected before is still there, and comes back with its history.
  await tx.insert(conversations).values({ userA, userB }).onConflictDoNothing()
  const [conversation] = await tx.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.userA, userA), eq(conversations.userB, userB)))
  const conversationId = conversation!.id
  await tx.insert(conversationParticipants).values([{ conversationId, userId: userA }, { conversationId, userId: userB }]).onConflictDoNothing()
  await notifyUser(tx, connection.initiatedBy, actorId, { kind: 'connection_accepted' })
  await deps.realtime.publish(tx, [userA, userB], { event: 'changed' })
  return { status: 'connected', conversationId }
}

/**
 * Asks to connect with someone met in Friends or in Dating. When that person has already asked,
 * the two are connected at once; otherwise the request waits for them and uses one of the
 * actor's ten requests a day.
 *
 * Refused with 403 `connection_unavailable` unless the mode's pair rule holds (`friendsPairAllowed`
 * or `datingPairAllowed`), with 409 `connection_mode_conflict` when the two already have a
 * request or connection that began in the other mode, and with 429 `request_limit` when the
 * actor has no requests left. Asking again changes nothing.
 *
 * Takes the pair's lock and the actor's, so it comes first in its transaction.
 */
export async function requestConnection(deps: Pick<Deps, 'realtime'>, tx: Tx, request: { actorId: string, targetId: string, mode: DiscoveryMode }): Promise<ConnectionState> {
  const { actorId, targetId, mode } = request
  if (actorId === targetId) throw badRequest('invalid_target', 'Choose someone other than yourself.')
  await lockPair(tx, actorId, targetId)
  await lockUsers(tx, actorId)
  if (!await holds(tx, mode === 'friends' ? friendsPairAllowed(actorId, targetId) : datingPairAllowed(actorId, targetId))) throw unavailable()

  let [existing] = await tx.select().from(connections).where(pairIs(connections, actorId, targetId)).for('update')
  if (existing?.revokedAt) {
    // The block that revoked it is gone, or the pair rule would have failed: start over.
    await tx.delete(connections).where(eq(connections.id, existing.id))
    existing = undefined
  }
  if (!existing) {
    const allowance = await requestAllowance(tx, actorId)
    if (allowance.remaining === 0) {
      const retryAfterSeconds = Math.max(1, Math.ceil((allowance.availableAt!.getTime() - Date.now()) / 1000))
      throw new ApiError(429, 'request_limit', 'You have sent 10 requests in the last 24 hours. Try again later.', allowance, { 'Retry-After': String(retryAfterSeconds) })
    }
    await tx.insert(sentConnectionRequests).values({ userId: actorId })
    await tx.insert(connections).values({
      userA: sql`least(${actorId}::uuid, ${targetId}::uuid)`,
      userB: sql`greatest(${actorId}::uuid, ${targetId}::uuid)`,
      initiatedBy: actorId,
      mode,
    })
    await notifyUser(tx, targetId, actorId, { kind: 'connection_request' })
    await deps.realtime.publish(tx, [actorId, targetId], { event: 'changed' })
    return { status: 'sent', conversationId: null }
  }
  // A connection that began in Friends, or before modes were recorded, is not taken over by
  // Dating, nor one that began in Dating by Friends.
  if (mode === 'dating' ? existing.mode !== 'dating' : existing.mode === 'dating') {
    throw conflict('connection_mode_conflict', mode === 'dating' ? 'You already know this person outside Dating.' : 'You already know this person through Dating.')
  }
  if (existing.status === 'pending' && existing.initiatedBy !== actorId) return accept(deps, tx, existing, actorId)
  return connectionState(tx, actorId, targetId)
}

/**
 * Accepts the request `otherId` sent to the actor, which connects the two and opens their chat.
 * Refused with 409 `no_incoming_request` when there is none, and with 403
 * `connection_unavailable` unless both are still discoverable. Accepting again changes nothing.
 */
export async function acceptConnection(deps: Pick<Deps, 'realtime'>, tx: Tx, request: { actorId: string, otherId: string }): Promise<ConnectionState> {
  const { actorId, otherId } = request
  if (actorId === otherId) throw badRequest('invalid_target', 'Choose someone other than yourself.')
  await lockPair(tx, actorId, otherId)
  const [existing] = await tx.select().from(connections).where(and(pairIs(connections, actorId, otherId), liveConnection)).for('update')
  if (existing?.status === 'accepted') return connectionState(tx, actorId, otherId)
  if (!existing || existing.initiatedBy === actorId) throw conflict('no_incoming_request', 'There is no request from this person to accept.')
  if (!await holds(tx, sql`${discoverable(actorId)} and ${discoverable(otherId)}`)) throw unavailable()
  return accept(deps, tx, existing, actorId)
}

/**
 * Ends whatever connection or request two people have, for good. The blocks module calls it in
 * the transaction that places a block. Returns whether there was something to end.
 */
export async function revokeContact(tx: Tx, a: string, b: string) {
  await lockPair(tx, a, b)
  const revoked = await tx.update(connections).set({ revokedAt: sql`now()` })
    .where(and(pairIs(connections, a, b), isNull(connections.revokedAt))).returning({ id: connections.id })
  return revoked.length > 0
}
