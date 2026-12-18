import { and, eq, or } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { ConnectionPageSchema, ConnectionRequestPageSchema, RequestAllowanceSchema } from '../../shared/connections.js'
import { blocks } from '../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../src/connections/schema.js'
import { conversations, messages } from '../src/conversations/schema.js'
import { photos } from '../src/photos/schema.js'
import { pushOutbox } from '../src/push/schema.js'
import type { RealtimeEvent } from '../src/realtime/hub.js'
import { REQUEST_LIMIT, requestAllowance, requestConnection } from '../src/rules/connections.js'
import type { DiscoveryMode } from '../src/rules/location.js'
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

const connectionOf = async (a: TestUser, b: TestUser) => (await h.db.select().from(connections)
  .where(or(and(eq(connections.userA, a.id), eq(connections.userB, b.id)), and(eq(connections.userA, b.id), eq(connections.userB, a.id)))))[0]

/** The user as a list names them to someone who may see their profile and photo. */
async function person(user: TestUser) {
  const [photo] = await h.db.select({ id: photos.id }).from(photos).where(and(eq(photos.userId, user.id), eq(photos.position, 1)))
  return { id: user.id, displayName: `User ${user.id.slice(0, 8)}`, photoId: photo?.id ?? null }
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)

/** A waiting request sent at a known moment, so that lists have a known order. */
async function requestSent(from: TestUser, to: TestUser, createdAt: Date, mode: DiscoveryMode | null = 'friends') {
  const row = await f.request(from, to, mode)
  await h.db.update(connections).set({ createdAt }).where(eq(connections.id, row.id))
  return createdAt
}

const state = async (actor: TestUser, other: TestUser) => (await h.request('GET', `/api/connections/${other.id}`, { token: actor.token })).body
const incoming = (user: TestUser, query = '') => h.request('GET', `/api/connections/requests/incoming${query}`, { token: user.token })
const sent = (user: TestUser, query = '') => h.request('GET', `/api/connections/requests/sent${query}`, { token: user.token })
const connected = (user: TestUser, query = '') => h.request('GET', `/api/connections${query}`, { token: user.token })
const accept = (actor: TestUser, other: TestUser) => h.request('POST', `/api/connections/requests/incoming/${other.id}/accept`, { token: actor.token })
const decline = (actor: TestUser, other: TestUser) => h.request('DELETE', `/api/connections/requests/incoming/${other.id}`, { token: actor.token })
const cancel = (actor: TestUser, other: TestUser) => h.request('DELETE', `/api/connections/requests/sent/${other.id}`, { token: actor.token })
const disconnect = (actor: TestUser, other: TestUser) => h.request('DELETE', `/api/connections/${other.id}`, { token: actor.token })
const peopleIn = (response: { body: { items: { person: { id: string } }[] } }) => response.body.items.map(item => item.person.id)

describe('every connections route', () => {
  it('needs a session', async () => {
    const other = crypto.randomUUID()
    for (const [method, path] of [
      ['GET', '/api/connections'], ['GET', '/api/connections/requests/allowance'], ['GET', '/api/connections/requests/incoming'],
      ['GET', '/api/connections/requests/sent'], ['GET', `/api/connections/${other}`], ['DELETE', `/api/connections/${other}`],
      ['POST', `/api/connections/requests/incoming/${other}/accept`], ['DELETE', `/api/connections/requests/incoming/${other}`],
      ['DELETE', `/api/connections/requests/sent/${other}`],
    ] as const) {
      const refused = await h.request(method, path)
      expect([method, path, refused.status, refused.body.error.code]).toEqual([method, path, 401, 'unauthenticated'])
    }
  })

  it('refuses an id that is no uuid, and one that is the user\'s own', async () => {
    const me = await f.friend()
    for (const [method, path] of [
      ['GET', '/api/connections/:id'], ['DELETE', '/api/connections/:id'], ['POST', '/api/connections/requests/incoming/:id/accept'],
      ['DELETE', '/api/connections/requests/incoming/:id'], ['DELETE', '/api/connections/requests/sent/:id'],
    ] as const) {
      const malformed = await h.request(method, path.replace(':id', 'someone'), { token: me.token })
      expect([path, malformed.status, malformed.body.error.code]).toEqual([path, 400, 'invalid_request'])
      const own = await h.request(method, path.replace(':id', me.id), { token: me.token })
      expect([path, own.status, own.body.error.code]).toEqual([path, 400, 'invalid_target'])
    }
  })
})

describe('GET /api/connections/requests/allowance', () => {
  it('starts at ten requests with none used', async () => {
    const me = await f.friend()
    const allowance = await h.request('GET', '/api/connections/requests/allowance', { token: me.token })
    expect(allowance.status).toBe(200)
    expect(allowance.body).toEqual({ limit: 10, used: 0, remaining: 10, availableAt: null })
  })

  it('counts every request of the last 24 hours and says when the next one comes free', async () => {
    const me = await f.friend()
    await h.db.insert(sentConnectionRequests).values(Array.from({ length: REQUEST_LIMIT }, (_, index) => (
      { userId: me.id, createdAt: new Date(Date.now() - (index + 1) * 3_600_000) })))
    await h.db.insert(sentConnectionRequests).values({ userId: me.id, createdAt: new Date(Date.now() - 25 * 3_600_000) })
    const allowance = await h.request('GET', '/api/connections/requests/allowance', { token: me.token })
    const body = RequestAllowanceSchema.parse(allowance.body)
    expect(body).toMatchObject({ limit: 10, used: 10, remaining: 0 })
    // The oldest of the ten was sent ten hours ago, so the next request comes free in fourteen.
    expect(Math.round((Date.parse(body.availableAt!) - Date.now()) / 3_600_000)).toBe(14)
  })

  it('is not given back by a cancelled or declined request', async () => {
    const [me, ada, bo] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(me, ada)
    await f.request(me, bo)
    expect((await cancel(me, ada)).status).toBe(204)
    expect((await decline(bo, me)).status).toBe(204)
    const allowance = await h.request('GET', '/api/connections/requests/allowance', { token: me.token })
    expect(allowance.body).toMatchObject({ used: 2, remaining: 8 })
  })
})

describe('GET /api/connections/:userId', () => {
  it('tells where the two stand, from each side', async () => {
    const [me, stranger, asked, asking, friend] = [await f.friend(), await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    await f.request(me, asked)
    await f.request(asking, me)
    const conversationId = await f.connect(me, friend)
    expect(await state(me, stranger)).toEqual({ status: 'none', conversationId: null })
    expect(await state(me, asked)).toEqual({ status: 'sent', conversationId: null })
    expect(await state(me, asking)).toEqual({ status: 'incoming', conversationId: null })
    expect(await state(me, friend)).toEqual({ status: 'connected', conversationId })
    expect(await state(friend, me)).toEqual({ status: 'connected', conversationId })
  })

  it('is none across a block and for someone who does not exist', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(me, friend)
    await f.block(friend, me)
    expect(await state(me, friend)).toEqual({ status: 'none', conversationId: null })
    expect(await state(friend, me)).toEqual({ status: 'none', conversationId: null })
    expect((await h.request('GET', `/api/connections/${crypto.randomUUID()}`, { token: me.token })).body).toEqual({ status: 'none', conversationId: null })
  })
})

describe('GET /api/connections/requests/incoming and /sent', () => {
  it('lists the requests that wait, newest first, with the person on the other side', async () => {
    const [me, ada, bo, cy] = [await f.friend(), await f.friend(), await f.dater(), await f.friend()]
    const fromAda = await requestSent(ada, me, minutesAgo(30))
    const fromBo = await requestSent(bo, me, minutesAgo(10), 'dating')
    const toCy = await requestSent(me, cy, minutesAgo(20), null)

    const received = await incoming(me)
    expect(received.status).toBe(200)
    expect(ConnectionRequestPageSchema.parse(received.body)).toEqual(received.body)
    expect(received.body).toEqual({
      items: [
        { person: await person(bo), mode: 'dating', requestedAt: fromBo.toISOString() },
        { person: await person(ada), mode: 'friends', requestedAt: fromAda.toISOString() },
      ],
      nextCursor: null,
    })
    expect((await sent(me)).body).toEqual({ items: [{ person: await person(cy), mode: null, requestedAt: toCy.toISOString() }], nextCursor: null })
    expect(peopleIn(await sent(ada))).toEqual([me.id])
    expect(peopleIn(await incoming(cy))).toEqual([me.id])
    expect(peopleIn(await incoming(ada))).toEqual([])
  })

  it('shows a request only while both people are discoverable', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.request(ada, me)
    for (const hidden of [ada, me]) {
      await f.saveSettings(hidden, { discoverable: false })
      expect(peopleIn(await incoming(me))).toEqual([])
      expect(peopleIn(await sent(ada))).toEqual([])
      await f.saveSettings(hidden, { discoverable: true })
    }
    expect(peopleIn(await incoming(me))).toEqual([ada.id])

    await f.ban(ada)
    expect(peopleIn(await incoming(me))).toEqual([])
  })

  it('shows no request once either has blocked the other, also after the unblock', async () => {
    const [me, ada, bo] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(ada, me)
    await f.request(me, bo)
    await f.block(me, ada)
    await f.block(bo, me)
    expect(peopleIn(await incoming(me))).toEqual([])
    expect(peopleIn(await sent(me))).toEqual([])
    expect(peopleIn(await sent(ada))).toEqual([])
    expect(peopleIn(await incoming(bo))).toEqual([])

    await h.db.delete(blocks)
    expect(peopleIn(await incoming(me))).toEqual([])
    expect(peopleIn(await sent(me))).toEqual([])
  })

  it('leaves out the people the user is already connected to', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(friend, me)
    expect(peopleIn(await incoming(me))).toEqual([])
    expect(peopleIn(await sent(friend))).toEqual([])
  })

  it('pages through a long list without repeating or skipping anyone', async () => {
    const me = await f.friend()
    const senders = []
    // Two pairs of requests share a moment: the order within each must still be fixed.
    const moments = [minutesAgo(3), minutesAgo(2), minutesAgo(1)]
    for (let n = 0; n < 5; n++) {
      const sender = await f.friend()
      await requestSent(sender, me, moments[Math.floor(n / 2)]!)
      senders.push(sender.id)
    }
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page = await incoming(me, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
      expect(page.status).toBe(200)
      expect(page.body.items.length).toBeLessThanOrEqual(2)
      seen.push(...peopleIn(page))
      cursor = page.body.nextCursor
    } while (cursor)
    expect(seen).toHaveLength(5)
    expect([...seen].sort()).toEqual([...senders].sort())
    expect(seen).toEqual(peopleIn(await incoming(me)))
  })

  it('refuses a cursor it did not issue and a page size out of range', async () => {
    const me = await f.friend()
    for (const list of [incoming, sent, connected]) {
      const cursor = await list(me, '?cursor=bm90IGEgY3Vyc29y')
      expect([cursor.status, cursor.body.error.code]).toEqual([400, 'invalid_cursor'])
      for (const limit of ['0', '101', 'many']) {
        const size = await list(me, `?limit=${limit}`)
        expect([limit, size.status, size.body.error.code]).toEqual([limit, 400, 'invalid_request'])
      }
    }
  })
})

describe('GET /api/connections', () => {
  it('lists the people the user is connected to, most recently connected first, with their conversation', async () => {
    const [me, ada, bo, asked] = [await f.friend(), await f.friend(), await f.dater(), await f.friend()]
    const withAda = await f.connect(me, ada)
    const withBo = await f.connect(bo, me, 'dating')
    await f.request(me, asked)
    const earlier = new Date(Date.now() - 3_600_000)
    await h.db.update(connections).set({ respondedAt: earlier }).where(eq(connections.id, (await connectionOf(me, ada))!.id))

    const list = await connected(me)
    expect(list.status).toBe(200)
    expect(ConnectionPageSchema.parse(list.body)).toEqual(list.body)
    expect(list.body).toEqual({
      items: [
        { person: await person(bo), mode: 'dating', conversationId: withBo, connectedAt: expect.any(String) },
        { person: await person(ada), mode: 'friends', conversationId: withAda, connectedAt: earlier.toISOString() },
      ],
      nextCursor: null,
    })
    expect(peopleIn(await connected(ada))).toEqual([me.id])
    expect(peopleIn(await connected(asked))).toEqual([])
  })

  it('keeps a connection listed when the other person stops being discoverable', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(me, friend)
    await f.saveSettings(friend, { discoverable: false })
    expect((await connected(me)).body.items).toEqual([expect.objectContaining({ person: await person(friend) })])
  })

  it('drops a connection that a block has ended, for both, also after the unblock', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(me, friend)
    await f.block(friend, me)
    expect(peopleIn(await connected(me))).toEqual([])
    expect(peopleIn(await connected(friend))).toEqual([])
    await h.db.delete(blocks)
    expect(peopleIn(await connected(me))).toEqual([])
  })

  it('pages through a long list', async () => {
    const me = await f.friend()
    for (let n = 0; n < 3; n++) await f.connect(me, await f.friend())
    const first = await connected(me, '?limit=2')
    expect(first.body.items).toHaveLength(2)
    const second = await connected(me, `?limit=2&cursor=${first.body.nextCursor}`)
    expect(second.body.items).toHaveLength(1)
    expect(second.body.nextCursor).toBeNull()
    expect(new Set([...peopleIn(first), ...peopleIn(second)]).size).toBe(3)
  })
})

describe('POST /api/connections/requests/incoming/:userId/accept', () => {
  it('connects the two, opens their conversation, tells both and alerts the one who asked', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.device(ada)
    await f.request(ada, me)
    const accepted = await accept(me, ada)
    expect(accepted.status).toBe(200)
    expect(accepted.body).toEqual({ status: 'connected', conversationId: expect.any(String) })
    expect(await state(ada, me)).toEqual(accepted.body)
    expect(published).toEqual([changedFor(me, ada)])
    expect((await h.db.select().from(pushOutbox)).map(row => [row.userId, row.kind])).toEqual([[ada.id, 'connection_accepted']])
    expect(peopleIn(await incoming(me))).toEqual([])
    expect(peopleIn(await connected(me))).toEqual([ada.id])
    expect(peopleIn(await connected(ada))).toEqual([me.id])

    // Accepting again changes nothing.
    published.length = 0
    expect((await accept(me, ada)).body).toEqual(accepted.body)
    expect(published).toEqual([])
  })

  it('is refused when that person sent no request', async () => {
    const [me, stranger, asked] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(me, asked)
    for (const other of [stranger, asked]) {
      const refused = await accept(me, other)
      expect([refused.status, refused.body.error.code]).toEqual([409, 'no_incoming_request'])
    }
    expect(await state(me, asked)).toMatchObject({ status: 'sent' })
  })

  it('is refused unless both are still discoverable', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.request(ada, me)
    await f.saveSettings(ada, { discoverable: false })
    const refused = await accept(me, ada)
    expect([refused.status, refused.body.error.code]).toEqual([403, 'connection_unavailable'])
    expect(await connectionOf(me, ada)).toMatchObject({ status: 'pending' })
  })

  it('is refused once either has blocked the other', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.request(ada, me)
    await f.block(ada, me)
    const refused = await accept(me, ada)
    expect([refused.status, refused.body.error.code]).toEqual([409, 'no_incoming_request'])
  })
})

describe('DELETE /api/connections/requests/incoming/:userId', () => {
  it('declines the request: it is gone for both, both are told, and the sender may ask again', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.device(ada)
    await f.request(ada, me)
    const declined = await decline(me, ada)
    expect([declined.status, declined.body]).toEqual([204, null])
    expect(await connectionOf(me, ada)).toBeUndefined()
    expect(await state(ada, me)).toEqual({ status: 'none', conversationId: null })
    expect(published).toEqual([changedFor(me, ada)])
    expect(await h.db.select().from(pushOutbox)).toEqual([])

    expect(await h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: ada.id, targetId: me.id, mode: 'friends' }))).toMatchObject({ status: 'sent' })
    expect(await requestAllowance(h.db, ada.id)).toMatchObject({ used: 2 })
  })

  it('changes nothing when there is no request from that person', async () => {
    const [me, stranger, asked] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(me, asked)
    expect((await decline(me, stranger)).status).toBe(204)
    // The request the user sent is not theirs to decline.
    expect((await decline(me, asked)).status).toBe(204)
    expect(await connectionOf(me, asked)).toMatchObject({ status: 'pending', initiatedBy: me.id })
    expect(published).toEqual([])
  })

  it('is refused once the two are connected', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(friend, me)
    const refused = await decline(me, friend)
    expect([refused.status, refused.body.error.code]).toEqual([409, 'request_already_accepted'])
    expect(await connectionOf(me, friend)).toMatchObject({ status: 'accepted' })
    expect(published).toEqual([])
  })
})

describe('DELETE /api/connections/requests/sent/:userId', () => {
  it('takes the request back: it is gone for both and both are told', async () => {
    const [me, ada] = [await f.friend(), await f.friend()]
    await f.request(me, ada)
    const cancelled = await cancel(me, ada)
    expect([cancelled.status, cancelled.body]).toEqual([204, null])
    expect(await connectionOf(me, ada)).toBeUndefined()
    expect(peopleIn(await incoming(ada))).toEqual([])
    expect(published).toEqual([changedFor(me, ada)])

    // Cancelling again finds nothing and still succeeds.
    published.length = 0
    expect((await cancel(me, ada)).status).toBe(204)
    expect(published).toEqual([])
  })

  it('changes nothing when the request is the other person\'s', async () => {
    const [me, asking] = [await f.friend(), await f.friend()]
    await f.request(asking, me)
    expect((await cancel(me, asking)).status).toBe(204)
    expect(await connectionOf(me, asking)).toMatchObject({ status: 'pending', initiatedBy: asking.id })
    expect(published).toEqual([])
  })

  it('is refused once the request has been accepted', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    await f.connect(me, friend)
    const refused = await cancel(me, friend)
    expect([refused.status, refused.body.error.code]).toEqual([409, 'request_already_accepted'])
    expect(await connectionOf(me, friend)).toMatchObject({ status: 'accepted' })
  })
})

describe('DELETE /api/connections/:userId', () => {
  it('ends the connection for both and keeps their messages', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const conversationId = await f.conversation(me, friend, [{ from: me, body: 'hello' }, { from: friend, body: 'hi' }])
    const ended = await disconnect(me, friend)
    expect([ended.status, ended.body]).toEqual([204, null])
    expect(await connectionOf(me, friend)).toBeUndefined()
    expect(await state(friend, me)).toEqual({ status: 'none', conversationId: null })
    expect(peopleIn(await connected(friend))).toEqual([])
    expect(published).toEqual([changedFor(me, friend)])
    expect(await h.db.select({ id: conversations.id }).from(conversations)).toEqual([{ id: conversationId }])
    expect(await h.db.select().from(messages)).toHaveLength(2)

    published.length = 0
    expect((await disconnect(me, friend)).status).toBe(204)
    expect(published).toEqual([])
  })

  it('brings the conversation back when the two connect again', async () => {
    const [me, friend] = [await f.friend(), await f.friend()]
    const conversationId = await f.conversation(me, friend, [{ from: me, body: 'hello' }])
    await disconnect(friend, me)
    await h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: friend.id, targetId: me.id, mode: 'friends' }))
    expect((await accept(me, friend)).body).toEqual({ status: 'connected', conversationId })
    expect((await connected(me)).body.items).toEqual([expect.objectContaining({ conversationId })])
  })

  it('leaves a waiting request alone, whoever sent it', async () => {
    const [me, asked, asking] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(me, asked)
    await f.request(asking, me)
    expect((await disconnect(me, asked)).status).toBe(204)
    expect((await disconnect(me, asking)).status).toBe(204)
    expect(await connectionOf(me, asked)).toMatchObject({ status: 'pending' })
    expect(await connectionOf(me, asking)).toMatchObject({ status: 'pending' })
    expect(published).toEqual([])
  })
})

describe('across a block', () => {
  it('nobody can remove the connection the block ended, least of all the person who was blocked', async () => {
    const [blocker, blockedUser] = [await f.friend(), await f.friend()]
    await f.connect(blocker, blockedUser)
    await f.block(blocker, blockedUser)
    for (const [actor, other] of [[blockedUser, blocker], [blocker, blockedUser]] as const) {
      expect((await disconnect(actor, other)).status).toBe(204)
      expect((await decline(actor, other)).status).toBe(204)
      expect((await cancel(actor, other)).status).toBe(204)
    }
    expect(await connectionOf(blocker, blockedUser)).toMatchObject({ status: 'accepted', revokedAt: expect.any(Date) })
    expect(published).toEqual([])
  })

  it('nobody can remove a waiting request either, also after the unblock', async () => {
    const [asker, asked] = [await f.friend(), await f.friend()]
    await f.request(asker, asked)
    await f.block(asked, asker)
    expect((await cancel(asker, asked)).status).toBe(204)
    expect((await decline(asked, asker)).status).toBe(204)
    await h.db.delete(blocks)
    expect((await cancel(asker, asked)).status).toBe(204)
    expect(await connectionOf(asker, asked)).toMatchObject({ status: 'pending', revokedAt: expect.any(Date) })
  })

  it('a connection stays put while a block stands, even one that never revoked it', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.connect(a, b)
    await h.db.insert(blocks).values({ blockerId: b.id, blockedId: a.id })
    expect((await disconnect(a, b)).status).toBe(204)
    expect(await connectionOf(a, b)).toMatchObject({ status: 'accepted', revokedAt: null })
  })
})

describe('requests that race', () => {
  const ROUNDS = 6

  it('wait for the lock of the pair before they look at the connection', async () => {
    const [asker, asked] = [await f.friend(), await f.friend()]
    for (const [act, status, left] of [
      [() => accept(asked, asker), 200, 'accepted'], [() => decline(asked, asker), 204, undefined], [() => cancel(asker, asked), 204, undefined],
    ] as const) {
      await h.db.delete(connections)
      await f.request(asker, asked)
      const { waited, result } = await whilePairIsLocked(h, asker, asked, act)
      expect([waited, result.status, (await connectionOf(asker, asked))?.status]).toEqual([true, status, left])
    }
    // The accept above opened the pair's conversation, and a pair has one.
    await h.db.delete(conversations)
    await f.connect(asker, asked)
    const { waited, result } = await whilePairIsLocked(h, asker, asked, () => disconnect(asked, asker))
    expect([waited, result.status, await connectionOf(asker, asked)]).toEqual([true, 204, undefined])
  })

  it('accept against cancel: the two end up connected or with nothing, and each is told which', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const [asker, asked] = [await f.friend(), await f.friend()]
      await f.request(asker, asked)
      const [accepted, cancelled] = await Promise.all([accept(asked, asker), cancel(asker, asked)])
      const row = await connectionOf(asker, asked)
      if (accepted.status === 200) {
        expect(accepted.body).toMatchObject({ status: 'connected' })
        expect([cancelled.status, cancelled.body?.error.code]).toEqual([409, 'request_already_accepted'])
        expect(row).toMatchObject({ status: 'accepted' })
      } else {
        expect([accepted.status, accepted.body.error.code]).toEqual([409, 'no_incoming_request'])
        expect(cancelled.status).toBe(204)
        expect(row).toBeUndefined()
        expect(await h.db.select().from(conversations).where(or(eq(conversations.userA, asker.id), eq(conversations.userB, asker.id)))).toEqual([])
      }
    }
  })

  it('accept against decline from two of the user\'s devices: one of them wins', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const [asker, asked] = [await f.friend(), await f.friend()]
      await f.request(asker, asked)
      const [accepted, declined] = await Promise.all([accept(asked, asker), decline(asked, asker)])
      const row = await connectionOf(asker, asked)
      if (accepted.status === 200) {
        expect([declined.status, declined.body?.error.code]).toEqual([409, 'request_already_accepted'])
        expect(row).toMatchObject({ status: 'accepted' })
      } else {
        expect([accepted.status, accepted.body.error.code]).toEqual([409, 'no_incoming_request'])
        expect(declined.status).toBe(204)
        expect(row).toBeUndefined()
      }
    }
  })

  it('decline against the sender asking again: at most one request is left, and every one sent is counted', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const [asker, asked] = [await f.friend(), await f.friend()]
      await f.request(asker, asked)
      const [declined, asked2] = await Promise.all([
        decline(asked, asker),
        h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: asker.id, targetId: asked.id, mode: 'friends' })),
      ])
      expect(declined.status).toBe(204)
      expect(asked2).toEqual({ status: 'sent', conversationId: null })
      const row = await connectionOf(asker, asked)
      const { used } = await requestAllowance(h.db, asker.id)
      // Declined first: asking again made a new request, which counts. Asked first: asking
      // changed nothing, and the decline then removed the request.
      if (row) expect([row.status, row.initiatedBy, used]).toEqual(['pending', asker.id, 2])
      else expect(used).toBe(1)
    }
  })
})
