import { and, desc, eq, lt, or, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { UNREAD_COUNT_CAP, type SendMessage } from '../../../shared/messaging.js'
import { connections } from '../connections/schema.js'
import { countIncomingRequests } from '../connections/service.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockPair } from '../db/locks.js'
import { badRequest, notFound } from '../http/errors.js'
import { requestConflict } from '../http/idempotency.js'
import { notifyUser } from '../push/outbox.js'
import { visibleName, visiblePhotoId } from '../rules/audience.js'
import { contactAllowed, isContactAllowed } from '../rules/connections.js'
import { conversationParticipants, conversations, messages } from './schema.js'

/** Where a page of the inbox starts: after the conversation at this position. */
export interface InboxPosition {
  /** ISO 8601: when the conversation last saw a message, or was created if it has none. */
  at: string
  id: string
}

// A conversation exists for its two people only while they are in contact. To anyone else, and to
// the two once they disconnect or one blocks the other, it answers as if it were not there.
const unavailable = () => notFound('not_found', 'This conversation or connection is unavailable.')

const mine = alias(conversationParticipants, 'mine')
const theirs = alias(conversationParticipants, 'theirs')
const latest = alias(messages, 'latest')
const unread = alias(messages, 'unread')

const messageColumns = {
  id: messages.id,
  conversationId: messages.conversationId,
  seq: messages.seq,
  senderId: messages.senderId,
  body: messages.body,
  createdAt: messages.createdAt,
}

const takesPart = (userId: string) => or(eq(conversations.userA, userId), eq(conversations.userB, userId))

/** When a conversation last saw a message, or was created if it has none: what the inbox is ordered by. */
const lastActivity = sql`coalesce(${latest.createdAt}, ${conversations.createdAt})`

/** The messages the other person sent that the viewer has not read. */
const unreadMessages = (viewerId: string) =>
  sql`${unread.conversationId} = ${conversations.id} and ${unread.seq} > ${mine.lastReadSeq} and ${unread.senderId} <> ${viewerId}::uuid`

/** The conversations the viewer may see, each as the viewer sees it, latest activity first. */
async function visibleConversations(db: Queryable, viewerId: string, filter: SQL | undefined, limit: number) {
  const peer = sql<string>`(case when ${conversations.userA} = ${viewerId}::uuid then ${conversations.userB} else ${conversations.userA} end)`
  const rows = await db.select({
    id: conversations.id,
    personId: peer,
    displayName: visibleName(viewerId, peer),
    photoId: visiblePhotoId(viewerId, peer),
    mode: connections.mode,
    createdAt: conversations.createdAt,
    latestMessage: latest,
    unreadCount: sql<number>`(select count(*)::int from (select 1 from ${messages} as ${unread} where ${unreadMessages(viewerId)} limit ${UNREAD_COUNT_CAP}) as counted)`,
    lastReadSeq: mine.lastReadSeq,
    peerLastReadSeq: theirs.lastReadSeq,
  }).from(conversations)
    .innerJoin(mine, and(eq(mine.conversationId, conversations.id), eq(mine.userId, viewerId)))
    .innerJoin(theirs, and(eq(theirs.conversationId, conversations.id), eq(theirs.userId, peer)))
    .leftJoin(connections, and(eq(connections.userA, conversations.userA), eq(connections.userB, conversations.userB)))
    .leftJoin(latest, and(eq(latest.conversationId, conversations.id), eq(latest.seq, conversations.lastSeq)))
    .where(and(takesPart(viewerId), contactAllowed(conversations.userA, conversations.userB), filter))
    .orderBy(desc(lastActivity), desc(conversations.id))
    .limit(limit)
  return rows.map(({ personId, displayName, photoId, latestMessage, ...conversation }) => ({
    ...conversation,
    person: { id: personId, displayName, photoId },
    latestMessage: latestMessage && {
      id: latestMessage.id,
      conversationId: latestMessage.conversationId,
      seq: latestMessage.seq,
      senderId: latestMessage.senderId,
      body: latestMessage.body,
      createdAt: latestMessage.createdAt,
    },
  }))
}

/** The viewer's inbox: the conversations with the people they are in contact with. */
export function listConversations(db: Queryable, viewerId: string, position: InboxPosition | null, limit: number) {
  const after = position ? sql`(${lastActivity}, ${conversations.id}) < (${position.at}::timestamptz, ${position.id}::uuid)` : undefined
  return visibleConversations(db, viewerId, after, limit)
}

/** One conversation as the viewer sees it. 404 unless it is theirs and the two are in contact. */
export async function getConversation(db: Queryable, viewerId: string, conversationId: string) {
  const [conversation] = await visibleConversations(db, viewerId, eq(conversations.id, conversationId), 1)
  if (!conversation) throw unavailable()
  return conversation
}

/** The other participant of a conversation, whether or not the two are still in contact. */
async function otherParticipant(db: Queryable, userId: string, conversationId: string) {
  const [conversation] = await db.select({ userA: conversations.userA, userB: conversations.userB }).from(conversations)
    .where(and(eq(conversations.id, conversationId), takesPart(userId)))
  if (!conversation) throw unavailable()
  return conversation.userA === userId ? conversation.userB : conversation.userA
}

/**
 * The person `userId` shares a conversation with. 404 unless the conversation is theirs and the
 * two are in contact: the check everything inside a conversation starts with.
 */
export async function conversationPeer(db: Queryable, userId: string, conversationId: string) {
  const peerId = await otherParticipant(db, userId, conversationId)
  if (!await isContactAllowed(db, userId, peerId)) throw unavailable()
  return peerId
}

/** What waits for the user in Messages: conversations with something unread, and requests to answer. */
export async function getActivity(db: Queryable, userId: string) {
  const [counted] = await db.select({ count: sql<number>`count(*)::int` }).from(conversations)
    .innerJoin(mine, and(eq(mine.conversationId, conversations.id), eq(mine.userId, userId)))
    .where(and(
      takesPart(userId),
      contactAllowed(conversations.userA, conversations.userB),
      sql`exists (select 1 from ${messages} as ${unread} where ${unreadMessages(userId)})`,
    ))
  return { unreadConversations: counted!.count, incomingRequests: await countIncomingRequests(db, userId) }
}

/** A conversation's messages before position `before`, newest first. */
export async function listMessages(db: Queryable, viewerId: string, conversationId: string, before: number | null, limit: number) {
  await conversationPeer(db, viewerId, conversationId)
  return db.select(messageColumns).from(messages)
    .where(and(eq(messages.conversationId, conversationId), before === null ? undefined : lt(messages.seq, before)))
    .orderBy(desc(messages.seq))
    .limit(limit)
}

/**
 * Sends a message. It takes the next position in the conversation, counts as read by its sender,
 * alerts the other person's phone and tells both apps.
 *
 * Sending again with the same `requestId` returns the first message and changes nothing; the
 * same id with another body or in another conversation is 409 `request_conflict`. 404 unless the
 * two are in contact, which is checked under the pair's lock: a message is either sent before a
 * disconnect or a block, or refused.
 */
export function sendMessage({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, senderId: string, conversationId: string, input: SendMessage) {
  return db.transaction(async tx => {
    const peerId = await otherParticipant(tx, senderId, conversationId)
    await lockPair(tx, senderId, peerId)
    if (!await isContactAllowed(tx, senderId, peerId)) throw unavailable()

    // Positions are handed out under the row's lock, so they follow the order of commits without gaps.
    const [conversation] = await tx.select({ lastSeq: conversations.lastSeq }).from(conversations)
      .where(eq(conversations.id, conversationId)).for('update')
    const seq = conversation!.lastSeq + 1
    const [sent] = await tx.insert(messages)
      .values({ conversationId, seq, senderId, body: input.body, clientRequestId: input.requestId })
      .onConflictDoNothing({ target: [messages.senderId, messages.clientRequestId] })
      .returning(messageColumns)
    if (!sent) {
      const [first] = await tx.select(messageColumns).from(messages)
        .where(and(eq(messages.senderId, senderId), eq(messages.clientRequestId, input.requestId)))
      if (first?.conversationId !== conversationId || first.body !== input.body) throw requestConflict()
      return first
    }

    await tx.update(conversations).set({ lastSeq: seq }).where(eq(conversations.id, conversationId))
    await tx.update(conversationParticipants).set({ lastReadSeq: seq })
      .where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, senderId)))
    await notifyUser(tx, peerId, senderId, { kind: 'message', conversationId })
    await realtime.publish(tx, [senderId, peerId], { event: 'changed' })
    return sent
  })
}

/**
 * Records that the user has read the conversation up to message `seq`. The position only moves
 * forward: an older one changes nothing. Both apps are told when it moved. Refused with 400
 * `invalid_read_position` when the conversation has no message at `seq`.
 */
export function markRead({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, conversationId: string, seq: number) {
  return db.transaction(async tx => {
    const peerId = await conversationPeer(tx, userId, conversationId)
    const own = and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, userId))
    const [conversation] = await tx.select({ lastSeq: conversations.lastSeq }).from(conversations).where(eq(conversations.id, conversationId))
    if (seq > conversation!.lastSeq) throw badRequest('invalid_read_position', 'There is no message at that position in this conversation.')

    const moved = await tx.update(conversationParticipants).set({ lastReadSeq: seq })
      .where(and(own, lt(conversationParticipants.lastReadSeq, seq)))
      .returning({ lastReadSeq: conversationParticipants.lastReadSeq })
    if (moved[0]) {
      await realtime.publish(tx, [userId, peerId], { event: 'changed' })
      return moved[0]
    }
    const [current] = await tx.select({ lastReadSeq: conversationParticipants.lastReadSeq }).from(conversationParticipants).where(own)
    return current!
  })
}

/** Tells the other person's app that the user started or stopped typing. Nothing is stored. */
export async function announceTyping({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, conversationId: string, typing: boolean) {
  const peerId = await conversationPeer(db, userId, conversationId)
  await realtime.publish(db, [peerId], { event: 'typing', data: { conversationId, userId, typing } })
}
