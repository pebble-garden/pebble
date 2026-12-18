import { and, desc, eq, ne, or, sql, type SQL } from 'drizzle-orm'
import type { Deps } from '../context.js'
import { conversations } from '../conversations/schema.js'
import type { Queryable } from '../db/index.js'
import { lockPair } from '../db/locks.js'
import { badRequest, conflict } from '../http/errors.js'
import { visibleName, visiblePhotoId } from '../rules/audience.js'
import { acceptConnection, connectionState, liveConnection, requestAllowance } from '../rules/connections.js'
import { discoverable } from '../rules/discovery.js'
import { connections } from './schema.js'

/** Where a page of requests or connections starts: after the row at this position. */
export interface ListPosition {
  /** ISO 8601. */
  at: string
  userId: string
}

const invalidTarget = () => badRequest('invalid_target', 'Choose someone other than yourself.')
const alreadyAccepted = () => conflict('request_already_accepted', 'This request has already been accepted.')

/** The person on the other side of each `connections` row the viewer is part of. */
const otherSide = (viewerId: string) =>
  sql<string>`(case when ${connections.userA} = ${viewerId}::uuid then ${connections.userB} else ${connections.userA} end)`

const involves = (userId: string) => or(eq(connections.userA, userId), eq(connections.userB, userId))

const pairOf = (a: string, b: string) => (a < b
  ? and(eq(connections.userA, a), eq(connections.userB, b))
  : and(eq(connections.userA, b), eq(connections.userB, a)))

const after = (moment: SQL, other: SQL, position: ListPosition | null) =>
  (position ? sql`(${moment}, ${other}) < (${position.at}::timestamptz, ${position.userId}::uuid)` : undefined)

/**
 * The requests that wait for an answer and are shown to the viewer: the ones they received, or
 * the ones they sent. A request is shown only while it still stands and both people are
 * discoverable.
 */
function waitingRequests(viewerId: string, direction: 'incoming' | 'sent') {
  return and(
    involves(viewerId),
    eq(connections.status, 'pending'),
    direction === 'sent' ? eq(connections.initiatedBy, viewerId) : ne(connections.initiatedBy, viewerId),
    liveConnection,
    discoverable(viewerId),
    discoverable(otherSide(viewerId)),
  )
}

/** The viewer's waiting requests in one direction, newest first. */
export async function listRequests(db: Queryable, viewerId: string, direction: 'incoming' | 'sent', position: ListPosition | null, limit: number) {
  const other = otherSide(viewerId)
  const rows = await db.select({
    personId: other,
    displayName: visibleName(viewerId, other),
    photoId: visiblePhotoId(viewerId, other),
    mode: connections.mode,
    requestedAt: connections.createdAt,
  }).from(connections)
    .where(and(waitingRequests(viewerId, direction), after(sql`${connections.createdAt}`, other, position)))
    .orderBy(desc(connections.createdAt), desc(other))
    .limit(limit)
  return rows.map(({ personId, displayName, photoId, ...request }) => ({ person: { id: personId, displayName, photoId }, ...request }))
}

/** How many requests wait for the viewer's answer: the length of their incoming list. */
export async function countIncomingRequests(db: Queryable, viewerId: string) {
  const [counted] = await db.select({ count: sql<number>`count(*)::int` }).from(connections).where(waitingRequests(viewerId, 'incoming'))
  return counted!.count
}

/** The people the viewer is connected to, most recently connected first, each with the pair's conversation. */
export async function listConnections(db: Queryable, viewerId: string, position: ListPosition | null, limit: number) {
  const other = otherSide(viewerId)
  const connectedAt = sql<Date>`coalesce(${connections.respondedAt}, ${connections.createdAt})`.mapWith(connections.createdAt)
  const rows = await db.select({
    personId: other,
    displayName: visibleName(viewerId, other),
    photoId: visiblePhotoId(viewerId, other),
    mode: connections.mode,
    conversationId: conversations.id,
    connectedAt,
  }).from(connections)
    .leftJoin(conversations, and(eq(conversations.userA, connections.userA), eq(conversations.userB, connections.userB)))
    .where(and(involves(viewerId), eq(connections.status, 'accepted'), liveConnection, after(connectedAt, other, position)))
    .orderBy(desc(connectedAt), desc(other))
    .limit(limit)
  return rows.map(({ personId, displayName, photoId, ...connection }) => ({ person: { id: personId, displayName, photoId }, ...connection }))
}

/** The connection between the actor and one other person, as the actor sees it. */
export function getConnection(db: Queryable, actorId: string, otherId: string) {
  if (actorId === otherId) throw invalidTarget()
  return connectionState(db, actorId, otherId)
}

/** How many of the day's requests the user has left. Cancelling a request does not give one back. */
export const getRequestAllowance = (db: Queryable, userId: string) => requestAllowance(db, userId)

/** Accepts the request `otherId` sent to the actor; `acceptConnection` in `rules/connections.ts` has the rules. */
export function acceptRequest({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, actorId: string, otherId: string) {
  return db.transaction(tx => acceptConnection({ realtime }, tx, { actorId, otherId }))
}

/**
 * Deletes the pair's `connections` row if it still stands and is what the actor means to remove.
 * A row that a block has revoked counts as absent, so neither of the two can remove it. Takes the
 * pair's lock. Returns whether a row was deleted.
 */
function removeConnection({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, actorId: string, otherId: string, meant: (standing: typeof connections.$inferSelect) => boolean) {
  if (actorId === otherId) throw invalidTarget()
  return db.transaction(async tx => {
    await lockPair(tx, actorId, otherId)
    const [standing] = await tx.select().from(connections).where(and(pairOf(actorId, otherId), liveConnection)).for('update')
    if (!standing || !meant(standing)) return false
    await tx.delete(connections).where(eq(connections.id, standing.id))
    await realtime.publish(tx, [actorId, otherId], { event: 'changed' })
    return true
  })
}

/**
 * Declines the request `otherId` sent to the actor. Nothing changes when there is none. Refused
 * with 409 `request_already_accepted` once the two are connected.
 */
export function declineRequest(deps: Pick<Deps, 'db' | 'realtime'>, actorId: string, otherId: string) {
  return removeConnection(deps, actorId, otherId, standing => {
    if (standing.status === 'accepted') throw alreadyAccepted()
    return standing.initiatedBy === otherId
  })
}

/**
 * Takes back the request the actor sent to `otherId`. Nothing changes when there is none, and
 * the request still counts against the actor's daily limit. Refused with 409
 * `request_already_accepted` once the two are connected.
 */
export function cancelRequest(deps: Pick<Deps, 'db' | 'realtime'>, actorId: string, otherId: string) {
  return removeConnection(deps, actorId, otherId, standing => {
    if (standing.status === 'accepted') throw alreadyAccepted()
    return standing.initiatedBy === actorId
  })
}

/**
 * Ends the connection between the actor and `otherId`. Their conversation leaves both inboxes;
 * its messages are kept and come back if the two connect again. Nothing changes when the two are
 * not connected.
 */
export function disconnect(deps: Pick<Deps, 'db' | 'realtime'>, actorId: string, otherId: string) {
  return removeConnection(deps, actorId, otherId, standing => standing.status === 'accepted')
}
