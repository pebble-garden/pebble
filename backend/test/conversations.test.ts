import { and, asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { ConversationPageSchema, ConversationSchema, MessagePageSchema, MessageSchema } from '../../shared/messaging.js'
import { blocks } from '../src/blocks/schema.js'
import { connections } from '../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../src/conversations/schema.js'
import { rateLimits } from '../src/http/schema.js'
import { photos } from '../src/photos/schema.js'
import { pushOutbox } from '../src/push/schema.js'
import type { RealtimeEvent } from '../src/realtime/hub.js'
import { acceptConnection, requestConnection } from '../src/rules/connections.js'
import { createFixtures, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'
import { whilePairIsLocked } from './pair-lock.js'

const h = createHarness()
const f = createFixtures(h)

// What the routes publish, and whether inside the transaction that made the change.
const published: { userIds: string[], event: RealtimeEvent, inTransaction: boolean }[] = []
h.deps.realtime = {
  async publish(db, userIds, event) { published.push({ userIds: [...userIds].sort(), event, inTransaction: db !== h.db }) },
}
beforeEach(() => { published.length = 0 })

const changedFor = (...users: TestUser[]) => ({ userIds: users.map(user => user.id).sort(), event: { event: 'changed' }, inTransaction: true })

/** The user as a list names them to someone who may see their profile and photo. */
async function person(user: TestUser) {
  const [photo] = await h.db.select({ id: photos.id }).from(photos).where(and(eq(photos.userId, user.id), eq(photos.position, 1)))
  return { id: user.id, displayName: `User ${user.id.slice(0, 8)}`, photoId: photo?.id ?? null }
}

const inbox = (user: TestUser, query = '') => h.request('GET', `/api/conversations${query}`, { token: user.token })
const activity = async (user: TestUser) => (await h.request('GET', '/api/conversations/activity', { token: user.token })).body
const conversation = (user: TestUser, id: string) => h.request('GET', `/api/conversations/${id}`, { token: user.token })
const history = (user: TestUser, id: string, query = '') => h.request('GET', `/api/conversations/${id}/messages${query}`, { token: user.token })
const send = (user: TestUser, id: string, body: unknown, requestId: string = crypto.randomUUID()) =>
  h.request('POST', `/api/conversations/${id}/messages`, { token: user.token, body: { body, requestId } })
const read = (user: TestUser, id: string, seq: unknown) => h.request('POST', `/api/conversations/${id}/read`, { token: user.token, body: { seq } })
const typing = (user: TestUser, id: string, value: unknown) => h.request('POST', `/api/conversations/${id}/typing`, { token: user.token, body: { typing: value } })
const disconnect = (actor: TestUser, other: TestUser) => h.request('DELETE', `/api/connections/${other.id}`, { token: actor.token })

const storedMessages = (conversationId: string) => h.db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.seq))
const readPosition = async (user: TestUser, conversationId: string) => (await h.db.select().from(conversationParticipants)
  .where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, user.id))))[0]!.lastReadSeq
const lastSeq = async (conversationId: string) => (await h.db.select().from(conversations).where(eq(conversations.id, conversationId)))[0]!.lastSeq

/** Every route that works inside one conversation, called as `user`. */
const insideConversation = (user: TestUser, id: string) => [
  conversation(user, id), history(user, id), send(user, id, 'hello'), read(user, id, 0), typing(user, id, true),
]

async function expectUnavailable(user: TestUser, id: string) {
  for (const refused of await Promise.all(insideConversation(user, id))) {
    expect([refused.status, refused.body.error]).toEqual([404, { code: 'not_found', message: 'This conversation or connection is unavailable.' }])
  }
}

describe('every conversations route', () => {
  it('needs a session', async () => {
    const id = crypto.randomUUID()
    for (const [method, path] of [
      ['GET', '/api/conversations'], ['GET', '/api/conversations/activity'], ['GET', `/api/conversations/${id}`],
      ['GET', `/api/conversations/${id}/messages`], ['POST', `/api/conversations/${id}/messages`],
      ['POST', `/api/conversations/${id}/read`], ['POST', `/api/conversations/${id}/typing`],
    ] as const) {
      const refused = await h.request(method, path, method === 'POST' ? { body: {} } : {})
      expect([method, path, refused.status, refused.body.error.code]).toEqual([method, path, 401, 'unauthenticated'])
    }
  })

  it('refuses a conversation id that is no uuid', async () => {
    const me = await f.friend()
    for (const refused of await Promise.all(insideConversation(me, 'inbox'))) {
      expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    }
  })
})

describe('a conversation the user may not see', () => {
  it('answers as if it did not exist: to a stranger, and when there is none', async () => {
    const [a, b, stranger] = [await f.friend(), await f.friend(), await f.friend()]
    const id = await f.conversation(a, b, [{ from: a, body: 'hello' }])
    await expectUnavailable(stranger, id)
    await expectUnavailable(a, crypto.randomUUID())
    expect(await storedMessages(id)).toHaveLength(1)
    expect(published).toEqual([])
  })

  it('answers the same to both once they disconnect', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const id = await f.conversation(a, b, [{ from: a, body: 'hello' }])
    await disconnect(a, b)
    published.length = 0
    await expectUnavailable(a, id)
    await expectUnavailable(b, id)
    expect(published).toEqual([])
  })

  it('answers the same to both once either blocks the other, also after the unblock', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const id = await f.conversation(a, b, [{ from: a, body: 'hello' }])
    await f.block(b, a)
    await expectUnavailable(a, id)
    await expectUnavailable(b, id)
    await h.db.delete(blocks)
    await expectUnavailable(a, id)
    expect(await storedMessages(id)).toHaveLength(1)
  })

  it('answers the same while a request between the two only waits', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const id = await f.conversation(a, b, [])
    await disconnect(a, b)
    await f.request(a, b)
    await expectUnavailable(b, id)
  })
})

describe('GET /api/conversations', () => {
  it('lists the user\'s conversations as they see them, latest activity first', async () => {
    const [me, ada, bo, cy] = [await f.friend(), await f.friend(), await f.dater(), await f.friend()]
    const withAda = await f.conversation(me, ada, [{ from: me, body: 'hello' }, { from: ada, body: 'hi there' }])
    const withBo = await f.connect(bo, me, 'dating')
    const withCy = await f.conversation(cy, me, [{ from: cy, body: 'first' }])
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)
    await h.db.update(messages).set({ createdAt: minutesAgo(30) }).where(eq(messages.conversationId, withAda))
    await h.db.update(conversations).set({ createdAt: minutesAgo(20) }).where(eq(conversations.id, withBo))
    await h.db.update(messages).set({ createdAt: minutesAgo(10) }).where(eq(messages.conversationId, withCy))
    await h.db.update(conversationParticipants).set({ lastReadSeq: 1 }).where(eq(conversationParticipants.userId, ada.id))

    const list = await inbox(me)
    expect(list.status).toBe(200)
    expect(ConversationPageSchema.parse(list.body)).toEqual(list.body)
    const [latestFromAda] = (await storedMessages(withAda)).slice(-1)
    expect(list.body.nextCursor).toBeNull()
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([withCy, withBo, withAda])
    expect(list.body.items[2]).toEqual({
      id: withAda,
      person: await person(ada),
      mode: 'friends',
      createdAt: expect.any(String),
      latestMessage: { id: latestFromAda!.id, conversationId: withAda, seq: 2, senderId: ada.id, body: 'hi there', createdAt: latestFromAda!.createdAt.toISOString() },
      unreadCount: 1,
      lastReadSeq: 0,
      peerLastReadSeq: 1,
    })
    expect(list.body.items[1]).toMatchObject({ id: withBo, person: await person(bo), mode: 'dating', latestMessage: null, unreadCount: 0 })
    expect(list.body.items[0]).toMatchObject({ id: withCy, person: await person(cy), unreadCount: 1 })

    // Each of the two sees the other, and nobody sees a conversation they are not part of.
    expect((await inbox(ada)).body.items).toEqual([expect.objectContaining({ id: withAda, person: await person(me), unreadCount: 0, lastReadSeq: 1, peerLastReadSeq: 0 })])
  })

  it('counts only the other person\'s messages after the user\'s read position, up to 99', async () => {
    const [me, ada, bo] = [await f.friend(), await f.friend(), await f.friend()]
    const withAda = await f.conversation(me, ada, [
      { from: ada, body: 'one' }, { from: me, body: 'two' }, { from: ada, body: 'three' }, { from: ada, body: 'four' }, { from: me, body: 'five' },
    ])
    const withBo = await f.conversation(me, bo, Array.from({ length: 120 }, () => ({ from: bo, body: 'again' })))
    const unreadIn = async () => Object.fromEntries((await inbox(me)).body.items.map((item: { id: string, unreadCount: number }) => [item.id, item.unreadCount]))
    expect(await unreadIn()).toEqual({ [withAda]: 3, [withBo]: 99 })
    await read(me, withAda, 3)
    await read(me, withBo, 30)
    expect(await unreadIn()).toEqual({ [withAda]: 1, [withBo]: 90 })
    await read(me, withAda, 5)
    expect(await unreadIn()).toEqual({ [withAda]: 0, [withBo]: 90 })
  })

  it('leaves out a conversation once the two disconnect, and brings it back with its messages when they connect again', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'hello' }])
    await disconnect(friend, me)
    expect((await inbox(me)).body.items).toEqual([])
    expect((await inbox(friend)).body.items).toEqual([])

    await h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: me.id, targetId: friend.id, mode: 'friends' }))
    await h.db.transaction(tx => acceptConnection(h.deps, tx, { actorId: friend.id, otherId: me.id }))
    expect((await inbox(me)).body.items).toEqual([expect.objectContaining({ id, unreadCount: 1, latestMessage: expect.objectContaining({ body: 'hello' }) })])
    expect((await history(me, id)).body.items).toEqual([expect.objectContaining({ body: 'hello' })])
  })

  it('leaves out a conversation across a block, for both, also after the unblock', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.conversation(me, friend, [{ from: friend, body: 'hello' }])
    await f.block(me, friend)
    expect((await inbox(me)).body.items).toEqual([])
    expect((await inbox(friend)).body.items).toEqual([])
    await h.db.delete(blocks)
    expect((await inbox(friend)).body.items).toEqual([])
  })

  it('pages through a long inbox without repeating or skipping a conversation', async () => {
    const me = await f.friend()
    const ids = []
    for (let n = 0; n < 5; n++) ids.push(await f.connect(me, await f.friend()))
    // Two pairs share a moment of activity: the order within each must still be fixed.
    const moments = [new Date(Date.now() - 3000), new Date(Date.now() - 2000), new Date(Date.now() - 1000)]
    for (const [index, id] of ids.entries()) await h.db.update(conversations).set({ createdAt: moments[Math.floor(index / 2)]! }).where(eq(conversations.id, id))

    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page = await inbox(me, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
      expect(page.status).toBe(200)
      expect(page.body.items.length).toBeLessThanOrEqual(2)
      seen.push(...page.body.items.map((item: { id: string }) => item.id))
      cursor = page.body.nextCursor
    } while (cursor)
    expect(seen).toHaveLength(5)
    expect([...seen].sort()).toEqual([...ids].sort())
    expect(seen).toEqual((await inbox(me)).body.items.map((item: { id: string }) => item.id))
  })

  it('refuses a cursor it did not issue and a page size out of range', async () => {
    const me = await f.friend()
    const cursor = await inbox(me, '?cursor=bm90IGEgY3Vyc29y')
    expect([cursor.status, cursor.body.error.code]).toEqual([400, 'invalid_cursor'])
    const size = await inbox(me, '?limit=101')
    expect([size.status, size.body.error.code]).toEqual([400, 'invalid_request'])
  })
})

describe('GET /api/conversations/activity', () => {
  it('counts the conversations with something unread and the requests that wait', async () => {
    const [me, ada, bo, cy, asking] = [await f.friend(), await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    const withAda = await f.conversation(me, ada, [{ from: ada, body: 'one' }, { from: ada, body: 'two' }])
    await f.conversation(me, bo, [{ from: bo, body: 'one' }])
    await f.conversation(me, cy, [{ from: me, body: 'only mine' }])
    await f.request(asking, me)
    expect(await activity(me)).toEqual({ unreadConversations: 2, incomingRequests: 1 })
    expect(await activity(ada)).toEqual({ unreadConversations: 0, incomingRequests: 0 })

    await read(me, withAda, 1)
    expect(await activity(me)).toEqual({ unreadConversations: 2, incomingRequests: 1 })
    await read(me, withAda, 2)
    expect(await activity(me)).toEqual({ unreadConversations: 1, incomingRequests: 1 })
  })

  it('counts nothing the user cannot see', async () => {
    const [me, blockedFriend, formerFriend, hiddenAsker] = [await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    await f.conversation(me, blockedFriend, [{ from: blockedFriend, body: 'hello' }])
    await f.conversation(me, formerFriend, [{ from: formerFriend, body: 'hello' }])
    await f.request(hiddenAsker, me)
    await f.block(blockedFriend, me)
    await disconnect(formerFriend, me)
    await f.saveSettings(hiddenAsker, { discoverable: false })
    expect(await activity(me)).toEqual({ unreadConversations: 0, incomingRequests: 0 })
  })
})

describe('GET /api/conversations/:conversationId', () => {
  it('gives the conversation to each of the two as they see it', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'hello' }])
    const mine = await conversation(me, id)
    expect(mine.status).toBe(200)
    expect(ConversationSchema.parse(mine.body)).toEqual(mine.body)
    expect(mine.body).toMatchObject({ id, person: await person(friend), mode: 'friends', unreadCount: 1, lastReadSeq: 0, peerLastReadSeq: 0, latestMessage: { body: 'hello', seq: 1 } })
    expect((await conversation(friend, id)).body).toMatchObject({ id, person: await person(me), unreadCount: 0 })
    expect(mine.body).toEqual((await inbox(me)).body.items[0])
  })
})

describe('GET /api/conversations/:conversationId/messages', () => {
  it('gives the newest messages first and pages back to the first one', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, Array.from({ length: 65 }, (_, index) => ({ from: index % 2 ? me : friend, body: `message ${index + 1}` })))
    const newest = await history(me, id)
    expect(newest.status).toBe(200)
    expect(MessagePageSchema.parse(newest.body)).toEqual(newest.body)
    expect(newest.body.items.map((message: { seq: number }) => message.seq)).toEqual(Array.from({ length: 30 }, (_, index) => 65 - index))
    expect(newest.body.items[0]).toEqual({ id: expect.any(String), conversationId: id, seq: 65, senderId: friend.id, body: 'message 65', createdAt: expect.any(String) })

    const older = await history(me, id, `?cursor=${newest.body.nextCursor}`)
    expect(older.body.items.map((message: { seq: number }) => message.seq)).toEqual(Array.from({ length: 30 }, (_, index) => 35 - index))
    const oldest = await history(me, id, `?limit=50&cursor=${older.body.nextCursor}`)
    expect(oldest.body.items.map((message: { seq: number }) => message.seq)).toEqual([5, 4, 3, 2, 1])
    expect(oldest.body.nextCursor).toBeNull()

    // The other participant reads the same messages.
    expect((await history(friend, id, '?limit=100')).body.items).toHaveLength(65)
  })

  it('has no further page when the last page is exactly full, and none in an empty conversation', async () => {
    const [me, friend, other] = [await f.friend(), await f.friend(), await f.friend()]
    const full = await f.conversation(me, friend, [{ from: me, body: 'one' }, { from: me, body: 'two' }])
    const empty = await f.connect(me, other)
    expect((await history(me, full, '?limit=2')).body).toMatchObject({ items: [{ seq: 2 }, { seq: 1 }], nextCursor: null })
    expect((await history(me, empty)).body).toEqual({ items: [], nextCursor: null })
  })

  it('refuses a cursor it did not issue and a page size out of range', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const cursor = await history(me, id, '?cursor=bm90IGEgY3Vyc29y')
    expect([cursor.status, cursor.body.error.code]).toEqual([400, 'invalid_cursor'])
    const size = await history(me, id, '?limit=0')
    expect([size.status, size.body.error.code]).toEqual([400, 'invalid_request'])
  })
})

describe('POST /api/conversations/:conversationId/messages', () => {
  it('stores the message at the next position, counts it as read by its sender and tells both', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'hello' }])
    const sent = await send(me, id, '  hi there \n')
    expect(sent.status).toBe(201)
    expect(MessageSchema.parse(sent.body)).toEqual(sent.body)
    expect(sent.body).toEqual({ id: expect.any(String), conversationId: id, seq: 2, senderId: me.id, body: 'hi there', createdAt: expect.any(String) })
    expect((await storedMessages(id)).map(message => [message.seq, message.senderId, message.body])).toEqual([[1, friend.id, 'hello'], [2, me.id, 'hi there']])
    expect(await lastSeq(id)).toBe(2)
    expect(await readPosition(me, id)).toBe(2)
    expect(await readPosition(friend, id)).toBe(0)
    expect(published).toEqual([changedFor(me, friend)])
    expect((await inbox(friend)).body.items[0]).toMatchObject({ unreadCount: 1, latestMessage: sent.body })
  })

  it('alerts the other person\'s phone once while the alert waits to be sent, and nobody without a device', async () => {
    const [me, friend, other] = [await f.friend(), await f.friend(), await f.friend()]
    const withFriend = await f.connect(me, friend)
    const withOther = await f.connect(me, other)
    await f.device(friend)
    await f.device(me)
    await send(me, withFriend, 'one')
    await send(me, withFriend, 'two')
    await send(me, withOther, 'three')
    expect((await h.db.select().from(pushOutbox)).map(row => [row.userId, row.kind, row.ref])).toEqual([[friend.id, 'message', withFriend]])
  })

  it('takes a body of 1 to 2000 characters after trimming, where an emoji counts once, and nothing else', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    expect((await send(me, id, 'x'.repeat(2000))).status).toBe(201)
    expect((await send(me, id, `  ${'y'.repeat(2000)}  `)).status).toBe(201)
    expect((await send(me, id, '🌱'.repeat(2000))).status).toBe(201)
    for (const body of ['', '   \n\t ', 'x'.repeat(2001), '🌱'.repeat(2001), 'nul\u0000', 'half \ud83d', 7, null]) {
      const refused = await send(me, id, body)
      expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    }
    for (const bad of [{ body: 'hi' }, { body: 'hi', requestId: 'again' }, { body: 'hi', requestId: crypto.randomUUID(), seq: 9 }]) {
      const refused = await h.request('POST', `/api/conversations/${id}/messages`, { token: me.token, body: bad })
      expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    }
    const unreadable = await h.request('POST', `/api/conversations/${id}/messages`, { token: me.token, headers: { 'Content-Type': 'application/json' } })
    expect([unreadable.status, unreadable.body.error.code]).toEqual([400, 'invalid_json'])
    expect(await lastSeq(id)).toBe(3)
  })

  it('stores a message that only looks blank to some, rather than failing', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    for (const body of ['\u0085', '​', '\u001c', '᠎']) {
      const sent = await send(me, id, body)
      expect([JSON.stringify(body), sent.status]).toEqual([JSON.stringify(body), 201])
    }
  })

  it('returns the first message when the same request is sent again', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const requestId = crypto.randomUUID()
    const first = await send(me, id, 'hello', requestId)
    published.length = 0
    const again = await send(me, id, ' hello ', requestId.toUpperCase())
    expect(again.status).toBe(201)
    expect(again.body).toEqual(first.body)
    expect(await storedMessages(id)).toHaveLength(1)
    expect(await lastSeq(id)).toBe(1)
    expect(published).toEqual([])
    expect((await send(me, id, 'next')).body.seq).toBe(2)
  })

  it('refuses a request id that was used for a different message', async () => {
    const [me, friend, other] = [await f.friend(), await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const elsewhere = await f.connect(me, other)
    const requestId = crypto.randomUUID()
    await send(me, id, 'hello', requestId)
    for (const refused of [await send(me, id, 'goodbye', requestId), await send(me, elsewhere, 'hello', requestId)]) {
      expect([refused.status, refused.body.error.code]).toEqual([409, 'request_conflict'])
    }
    expect(await storedMessages(elsewhere)).toEqual([])
    expect(await lastSeq(elsewhere)).toBe(0)
    // Another sender may use the same id: it is theirs.
    expect((await send(friend, id, 'hello', requestId)).status).toBe(201)
  })

  it('does not replay a request once the two are out of contact', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const requestId = crypto.randomUUID()
    await send(me, id, 'hello', requestId)
    await f.block(friend, me)
    const refused = await send(me, id, 'hello', requestId)
    expect([refused.status, refused.body.error.code]).toEqual([404, 'not_found'])
  })

  it('lets a sender send 30 messages a minute, across all their conversations', async () => {
    const [me, friend, other] = [await f.friend(), await f.friend(), await f.friend()]
    const ids = [await f.connect(me, friend), await f.connect(me, other)]
    for (let n = 0; n < 30; n++) expect((await send(me, ids[n % 2]!, `message ${n}`)).status).toBe(201)
    const refused = await send(me, ids[0]!, 'one too many')
    expect([refused.status, refused.body.error.code]).toEqual([429, 'rate_limited'])
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(await lastSeq(ids[0]!)).toBe(15)
    // The other person's limit is their own.
    expect((await send(friend, ids[0]!, 'still here')).status).toBe(201)

    await h.db.update(rateLimits).set({ windowStart: new Date(Date.now() - 61_000) })
    expect((await send(me, ids[0]!, 'a minute later')).status).toBe(201)
  })

  it('numbers messages without gaps when both people send at once', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const sent = await Promise.all(Array.from({ length: 16 }, (_, index) => send(index % 2 ? me : friend, id, `message ${index}`)))
    expect(sent.map(response => response.status)).toEqual(Array.from({ length: 16 }, () => 201))
    expect(sent.map(response => response.body.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1))
    expect((await storedMessages(id)).map(message => message.seq)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1))
    expect(await lastSeq(id)).toBe(16)
    // Each sender has read up to their own newest message.
    for (const sender of [me, friend]) {
      const own = sent.filter(response => response.body.senderId === sender.id).map(response => response.body.seq)
      expect(await readPosition(sender, id)).toBe(Math.max(...own))
    }
  })

  it('stores one message when the same request arrives several times at once', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const requestId = crypto.randomUUID()
    const sent = await Promise.all(Array.from({ length: 5 }, () => send(me, id, 'hello', requestId)))
    expect(sent.map(response => response.status)).toEqual([201, 201, 201, 201, 201])
    expect(new Set(sent.map(response => response.body.id)).size).toBe(1)
    expect(await storedMessages(id)).toHaveLength(1)
    expect(await lastSeq(id)).toBe(1)
    expect(published).toEqual([changedFor(me, friend)])
  })

  it('waits for the lock of the pair before it checks that the two are in contact', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const { waited, result } = await whilePairIsLocked(h, me, friend, () => send(me, id, 'one moment'))
    expect([waited, result.status]).toEqual([true, 201])
  })

  it('against a disconnect: the message is sent before it, or refused', async () => {
    for (let round = 0; round < 6; round++) {
      const [me, friend] = [await f.friend(), await f.friend()]
      const id = await f.connect(me, friend)
      const [sent, ended] = await Promise.all([send(friend, id, 'still there?'), disconnect(me, friend)])
      expect(ended.status).toBe(204)
      expect(await h.db.select().from(connections)).toEqual([])
      const stored = await storedMessages(id)
      if (sent.status === 201) {
        expect(stored.map(message => message.body)).toEqual(['still there?'])
        expect(await lastSeq(id)).toBe(1)
      } else {
        expect([sent.status, sent.body.error.code]).toEqual([404, 'not_found'])
        expect(stored).toEqual([])
        expect(await lastSeq(id)).toBe(0)
      }
      await h.db.delete(conversations)
    }
  })
})

describe('POST /api/conversations/:conversationId/read', () => {
  it('moves the user\'s read position forward and tells both', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'one' }, { from: friend, body: 'two' }, { from: friend, body: 'three' }])
    const marked = await read(me, id, 2)
    expect([marked.status, marked.body]).toEqual([200, { lastReadSeq: 2 }])
    expect(await readPosition(me, id)).toBe(2)
    expect(await readPosition(friend, id)).toBe(0)
    expect(published).toEqual([changedFor(me, friend)])
    // The other person sees how far the user has read.
    expect((await conversation(friend, id)).body).toMatchObject({ lastReadSeq: 0, peerLastReadSeq: 2 })
    expect((await conversation(me, id)).body).toMatchObject({ lastReadSeq: 2, peerLastReadSeq: 0, unreadCount: 1 })
  })

  it('never moves back, and says nothing when it did not move', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'one' }, { from: friend, body: 'two' }, { from: friend, body: 'three' }])
    await read(me, id, 3)
    published.length = 0
    for (const seq of [3, 1, 0]) expect((await read(me, id, seq)).body).toEqual({ lastReadSeq: 3 })
    expect(await readPosition(me, id)).toBe(3)
    expect(published).toEqual([])
  })

  it('keeps the furthest position when two reads arrive at once', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, Array.from({ length: 8 }, () => ({ from: friend, body: 'again' })))
    await Promise.all([3, 8, 5, 1, 7].map(seq => read(me, id, seq)))
    expect(await readPosition(me, id)).toBe(8)
  })

  it('refuses a position the conversation has no message at', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.conversation(me, friend, [{ from: friend, body: 'one' }])
    const beyond = await read(me, id, 2)
    expect([beyond.status, beyond.body.error.code]).toEqual([400, 'invalid_read_position'])
    for (const seq of [-1, 1.5, '1', null]) {
      const refused = await read(me, id, seq)
      expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    }
    expect(await readPosition(me, id)).toBe(0)
    expect(published).toEqual([])
  })
})

describe('POST /api/conversations/:conversationId/typing', () => {
  it('tells the other person, and only them, and stores nothing', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    const started = await typing(me, id, true)
    expect([started.status, started.body]).toEqual([204, null])
    await typing(me, id, false)
    expect(published).toEqual([
      { userIds: [friend.id], event: { event: 'typing', data: { conversationId: id, userId: me.id, typing: true } }, inTransaction: false },
      { userIds: [friend.id], event: { event: 'typing', data: { conversationId: id, userId: me.id, typing: false } }, inTransaction: false },
    ])
    expect(await storedMessages(id)).toEqual([])
    expect(await h.db.select().from(pushOutbox)).toEqual([])
  })

  it('takes nothing but a typing flag', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    for (const value of ['yes', 1, null]) {
      const refused = await typing(me, id, value)
      expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    }
    const extra = await h.request('POST', `/api/conversations/${id}/typing`, { token: me.token, body: { typing: true, isGroup: false } })
    expect([extra.status, extra.body.error.code]).toEqual([400, 'invalid_request'])
    expect(published).toEqual([])
  })

  it('is limited to 120 a minute for each user', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const id = await f.connect(me, friend)
    for (let n = 0; n < 120; n++) expect((await typing(me, id, n % 2 === 0)).status).toBe(204)
    const refused = await typing(me, id, true)
    expect([refused.status, refused.body.error.code]).toEqual([429, 'rate_limited'])
    expect(published).toHaveLength(120)
    expect((await typing(friend, id, true)).status).toBe(204)
  })
})
