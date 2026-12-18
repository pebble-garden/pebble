import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BlockListSchema, BlockStateSchema } from '../../shared/blocks.js'
import { deleteUser } from '../src/auth/store.js'
import { blocks } from '../src/blocks/schema.js'
import { connections } from '../src/connections/schema.js'
import { conversations, messages } from '../src/conversations/schema.js'
import { mayViewProfile } from '../src/rules/audience.js'
import { profiles } from '../src/profile/schema.js'
import { isBlocked } from '../src/rules/blocks.js'
import { acceptConnection, connectionState, isContactAllowed, requestAllowance, requestConnection } from '../src/rules/connections.js'
import { isDatingPairAllowed } from '../src/rules/dating.js'
import { isFriendsPairAllowed } from '../src/rules/friends.js'
import { createFixtures, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

type Account = Pick<TestUser, 'id'>
const NOBODY: Account = { id: '7d0d3c53-7f6e-4f2a-9d43-3f1f8f6f0001' }
const NONE = { status: 'none', conversationId: null }

const block = (blocker: TestUser, user: Account) => h.request('PUT', `/api/blocks/${user.id}`, { token: blocker.token })
const unblock = (blocker: TestUser, user: Account) => h.request('DELETE', `/api/blocks/${user.id}`, { token: blocker.token })
const blockState = (blocker: TestUser, user: Account) => h.request('GET', `/api/blocks/${user.id}`, { token: blocker.token })
const blockList = (blocker: TestUser, query = '') => h.request('GET', `/api/blocks${query}`, { token: blocker.token })
const answer = ({ status, body }: { status: number, body: unknown }) => ({ status, body })

/** A block placed at a known time, for tests of the list's order. */
const blockedAt = (blocker: TestUser, user: Account, at: string) =>
  h.db.insert(blocks).values({ blockerId: blocker.id, blockedId: user.id, createdAt: new Date(at) })

const connectionOf = async (a: TestUser, b: TestUser) => {
  const [userA, userB] = [a.id, b.id].sort() as [string, string]
  return (await h.db.select().from(connections).where(and(eq(connections.userA, userA), eq(connections.userB, userB))))[0]
}
const ask = (actor: TestUser, target: TestUser) =>
  h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: actor.id, targetId: target.id, mode: 'friends' }))

/** Runs two things at the same moment, starting `one` first or `other` first. */
async function atOnce<One, Other>(oneFirst: boolean, one: () => Promise<One>, other: () => Promise<Other>): Promise<[One, Other]> {
  if (oneFirst) return Promise.all([one(), other()])
  const [otherResult, oneResult] = await Promise.all([other(), one()])
  return [oneResult, otherResult]
}

// Who the app told to refetch: the calls it made to its own realtime.
const publish = vi.spyOn(h.deps.realtime, 'publish')
beforeEach(() => publish.mockClear())
const told = () => publish.mock.calls.map(([db, userIds, event]) => ({ userIds: [...userIds].sort(), event, inTransaction: db !== h.db }))
const bothTold = (a: TestUser, b: TestUser) => ({ userIds: [a.id, b.id].sort(), event: { event: 'changed' }, inTransaction: true })

describe('PUT /api/blocks/:userId', () => {
  it('blocks the person, ends their connection and tells both to refetch', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)

    const placed = await block(a, b)
    expect(placed.status).toBe(200)
    expect(placed.body).toEqual({ userId: b.id, blocked: true })
    expect(BlockStateSchema.safeParse(placed.body).success).toBe(true)
    expect(await h.db.select().from(blocks)).toEqual([{ blockerId: a.id, blockedId: b.id, createdAt: expect.any(Date) }])
    expect(await isBlocked(h.db, b.id, a.id)).toBe(true)
    expect((await connectionOf(a, b))?.revokedAt).toBeInstanceOf(Date)
    expect(await connectionState(h.db, a.id, b.id)).toEqual(NONE)
    expect(await connectionState(h.db, b.id, a.id)).toEqual(NONE)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect(told()).toEqual([bothTold(a, b)])
  })

  it('ends a request that was waiting, whoever sent it, and the sender does not get the request back', async () => {
    const [a, sender, receiver] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(sender, a)
    await f.request(a, receiver)
    await block(a, sender)
    await block(a, receiver)
    expect(await connectionState(h.db, sender.id, a.id)).toEqual(NONE)
    expect(await connectionState(h.db, receiver.id, a.id)).toEqual(NONE)
    expect((await requestAllowance(h.db, sender.id)).used).toBe(1)
    expect((await requestAllowance(h.db, a.id)).used).toBe(1)
  })

  it('changes nothing and tells nobody when the person is already blocked', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await blockedAt(a, b, '2026-12-01T10:00:00.000Z')
    const again = await block(a, b)
    expect(answer(again)).toEqual({ status: 200, body: { userId: b.id, blocked: true } })
    expect(await h.db.select().from(blocks)).toEqual([{ blockerId: a.id, blockedId: b.id, createdAt: new Date('2026-12-01T10:00:00.000Z') }])
    expect(told()).toEqual([])
  })

  it('takes anyone with an account, with or without a profile or a connection', async () => {
    const [a, b] = [await h.user(), await h.user()]
    expect(answer(await block(a, b))).toEqual({ status: 200, body: { userId: b.id, blocked: true } })
    expect(told()).toEqual([bothTold(a, b)])
  })

  it('is refused for oneself', async () => {
    const a = await h.user()
    const refused = await block(a, a)
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_target')
    expect(await h.db.select().from(blocks)).toEqual([])
  })

  it('answers 404 for an account that does not exist, and stores nothing', async () => {
    const a = await h.user()
    const refused = await block(a, NOBODY)
    expect(refused.status).toBe(404)
    expect(refused.body.error.code).toBe('not_found')
    expect(await h.db.select().from(blocks)).toEqual([])
    expect(told()).toEqual([])
  })

  it('is refused for an id that is not a uuid', async () => {
    const a = await h.user()
    const refused = await block(a, { id: 'someone' })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
  })
})

describe('GET /api/blocks/:userId', () => {
  it('tells whether the signed-in user has blocked the person', async () => {
    const [a, b] = [await h.user(), await h.user()]
    expect(answer(await blockState(a, b))).toEqual({ status: 200, body: { userId: b.id, blocked: false } })
    await block(a, b)
    const blocked = await blockState(a, b)
    expect(answer(blocked)).toEqual({ status: 200, body: { userId: b.id, blocked: true } })
    expect(BlockStateSchema.safeParse(blocked.body).success).toBe(true)
    await unblock(a, b)
    expect((await blockState(a, b)).body).toEqual({ userId: b.id, blocked: false })
  })

  it('reads the id in lower case however it is written', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await block(a, b)
    expect((await blockState(a, { id: b.id.toUpperCase() })).body).toEqual({ userId: b.id, blocked: true })
  })

  it('is refused for oneself and for an id that is not a uuid', async () => {
    const a = await h.user()
    const self = await blockState(a, a)
    expect([self.status, self.body.error.code]).toEqual([400, 'invalid_target'])
    const malformed = await blockState(a, { id: '42' })
    expect([malformed.status, malformed.body.error.code]).toEqual([400, 'invalid_request'])
  })
})

describe('DELETE /api/blocks/:userId', () => {
  it('lifts the block and tells both to refetch, without bringing the connection back', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.connect(a, b)
    await block(a, b)
    publish.mockClear()

    const lifted = await unblock(a, b)
    expect(answer(lifted)).toEqual({ status: 204, body: null })
    expect(await h.db.select().from(blocks)).toEqual([])
    expect(await isBlocked(h.db, a.id, b.id)).toBe(false)
    expect((await connectionOf(a, b))?.revokedAt).toBeInstanceOf(Date)
    expect(await connectionState(h.db, a.id, b.id)).toEqual(NONE)
    expect(await connectionState(h.db, b.id, a.id)).toEqual(NONE)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect(told()).toEqual([bothTold(a, b)])
  })

  it('succeeds and tells nobody when there is no block to lift', async () => {
    const [a, b] = [await h.user(), await h.user()]
    expect(answer(await unblock(a, b))).toEqual({ status: 204, body: null })
    expect(answer(await unblock(a, NOBODY))).toEqual({ status: 204, body: null })
    expect(told()).toEqual([])
  })

  it('leaves a block the other person placed in force', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await block(a, b)
    await block(b, a)
    await unblock(a, b)
    expect(await h.db.select({ blockerId: blocks.blockerId, blockedId: blocks.blockedId }).from(blocks)).toEqual([{ blockerId: b.id, blockedId: a.id }])
    expect(await isBlocked(h.db, a.id, b.id)).toBe(true)
    expect((await blockState(a, b)).body).toEqual({ userId: b.id, blocked: false })
    expect((await blockState(b, a)).body).toEqual({ userId: a.id, blocked: true })
  })

  it('is refused for oneself and for an id that is not a uuid', async () => {
    const a = await h.user()
    const self = await unblock(a, a)
    expect([self.status, self.body.error.code]).toEqual([400, 'invalid_target'])
    const malformed = await unblock(a, { id: '42' })
    expect([malformed.status, malformed.body.error.code]).toEqual([400, 'invalid_request'])
  })
})

describe('GET /api/blocks', () => {
  it('lists the people the user has blocked, most recent first', async () => {
    const [me, first, second, third] = [await h.user(), await h.user(), await h.user(), await h.user()]
    await blockedAt(me, first, '2026-12-01T10:00:00.000Z')
    await blockedAt(me, third, '2026-12-03T10:00:00.250Z')
    await blockedAt(me, second, '2026-12-02T10:00:00.000Z')

    const listed = await blockList(me)
    expect(listed.status).toBe(200)
    expect(listed.body).toEqual({
      items: [
        { userId: third.id, displayName: null, blockedAt: '2026-12-03T10:00:00.250Z' },
        { userId: second.id, displayName: null, blockedAt: '2026-12-02T10:00:00.000Z' },
        { userId: first.id, displayName: null, blockedAt: '2026-12-01T10:00:00.000Z' },
      ],
      nextCursor: null,
    })
    expect(BlockListSchema.safeParse(listed.body).success).toBe(true)
  })

  it('names each blocked person by their display name', async () => {
    const [me, them] = [await f.onboarded(), await f.onboarded()]
    await block(me, them)
    const [profile] = await h.db.select({ displayName: profiles.displayName }).from(profiles).where(eq(profiles.userId, them.id))
    expect((await blockList(me)).body.items).toEqual([expect.objectContaining({ userId: them.id, displayName: profile!.displayName })])
  })

  it('is empty for someone who has blocked nobody', async () => {
    const me = await h.user()
    expect(answer(await blockList(me))).toEqual({ status: 200, body: { items: [], nextCursor: null } })
  })

  it('never lists a block placed on the user, nor one between other people', async () => {
    const [me, other, third] = [await h.user(), await h.user(), await h.user()]
    await block(other, me)
    await block(other, third)
    expect((await blockList(me)).body).toEqual({ items: [], nextCursor: null })
  })

  it('walks a long list page by page, also through blocks placed at the same moment', async () => {
    const me = await h.user()
    const people = [await h.user(), await h.user(), await h.user(), await h.user(), await h.user()]
    const times = ['2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:00.000Z', '2026-12-03T10:00:00.000Z']
    for (const [index, person] of people.entries()) await blockedAt(me, person, times[index]!)
    const expected = people.map((person, index) => ({ userId: person.id, displayName: null, blockedAt: times[index]! }))
      .sort((a, b) => (a.blockedAt === b.blockedAt ? (a.userId < b.userId ? 1 : -1) : a.blockedAt < b.blockedAt ? 1 : -1))

    const seen = []
    let query = '?limit=2'
    for (let pages = 0; pages < 5; pages++) {
      const page = BlockListSchema.parse((await blockList(me, query)).body)
      seen.push(...page.items)
      if (page.nextCursor === null) break
      expect(page.items).toHaveLength(2)
      query = `?limit=2&cursor=${encodeURIComponent(page.nextCursor)}`
    }
    expect(seen).toEqual(expected)
  })

  it('refuses a cursor it did not issue and a limit out of range', async () => {
    const me = await h.user()
    const forged = await blockList(me, '?cursor=not-a-cursor')
    expect([forged.status, forged.body.error.code]).toEqual([400, 'invalid_cursor'])
    const tooMany = await blockList(me, '?limit=101')
    expect([tooMany.status, tooMany.body.error.code]).toEqual([400, 'invalid_request'])
  })

  it('loses a block when either account is deleted', async () => {
    const [me, blocked, blocker] = [await h.user(), await h.user(), await h.user()]
    await block(me, blocked)
    await block(blocker, me)
    await deleteUser(h.db, blocked.id)
    expect((await blockList(me)).body.items).toEqual([])
    await deleteUser(h.db, blocker.id)
    expect(await h.db.select().from(blocks)).toEqual([])
  })
})

describe('the blocks routes', () => {
  it.each([
    ['GET', '/api/blocks'],
    ['GET', `/api/blocks/${NOBODY.id}`],
    ['PUT', `/api/blocks/${NOBODY.id}`],
    ['DELETE', `/api/blocks/${NOBODY.id}`],
  ])('%s %s needs a session', async (method, path) => {
    const refused = await h.request(method, path)
    expect([refused.status, refused.body.error.code]).toEqual([401, 'unauthenticated'])
  })

  it('limit how often one person may block and unblock, and nothing else', async () => {
    const [a, b] = [await h.user(), await h.user()]
    for (let round = 0; round < 15; round++) {
      expect((await block(a, b)).status).toBe(200)
      expect((await unblock(a, b)).status).toBe(204)
    }
    const refused = await block(a, b)
    expect([refused.status, refused.body.error.code]).toEqual([429, 'rate_limited'])
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await unblock(a, b)).status).toBe(429)
    expect((await blockState(a, b)).body).toEqual({ userId: b.id, blocked: false })
    expect((await blockList(a)).status).toBe(200)
    expect((await block(b, a)).status).toBe(200)
  })
})

describe('someone who has been blocked', () => {
  it('reads the same answers as before the block, and the same as about an account that does not exist', async () => {
    const [blocker, blocked] = [await h.user(), await h.user()]
    const before = { state: answer(await blockState(blocked, blocker)), list: answer(await blockList(blocked)) }
    await block(blocker, blocked)
    expect(answer(await blockState(blocked, blocker))).toEqual(before.state)
    expect(answer(await blockList(blocked))).toEqual(before.list)
    expect(before.state).toEqual({ status: 200, body: { userId: blocker.id, blocked: false } })
    expect(answer(await blockState(blocked, NOBODY))).toEqual({ status: 200, body: { userId: NOBODY.id, blocked: false } })
  })

  it('blocks and unblocks the blocker exactly as they could a stranger', async () => {
    const [blocker, blocked, stranger] = [await h.user(), await h.user(), await h.user()]
    await block(blocker, blocked)

    expect(answer(await unblock(blocked, blocker))).toEqual(answer(await unblock(blocked, stranger)))
    const back = await block(blocked, blocker)
    const other = await block(blocked, stranger)
    expect(answer(back)).toEqual({ status: 200, body: { userId: blocker.id, blocked: true } })
    expect(answer(other)).toEqual({ status: 200, body: { userId: stranger.id, blocked: true } })
    expect((await blockList(blocked)).body.items.map((item: { userId: string }) => item.userId).sort()).toEqual([blocker.id, stranger.id].sort())
    expect(answer(await unblock(blocked, blocker))).toEqual(answer(await unblock(blocked, stranger)))
  })
})

describe('a block, as the rest of the app sees it', () => {
  it('hides the two from each other in Friends and Dating, with their profiles and photos, until it is lifted', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.inDating(a)
    await f.inDating(b)
    await f.request(a, b)
    const sees = async (viewer: TestUser, person: TestUser) => ({
      friends: await isFriendsPairAllowed(h.db, viewer.id, person.id),
      dating: await isDatingPairAllowed(h.db, viewer.id, person.id),
      profile: await mayViewProfile(h.db, viewer.id, person.id),
    })
    expect(await sees(a, b)).toEqual({ friends: true, dating: true, profile: true })

    await block(b, a)
    expect(await sees(a, b)).toEqual({ friends: false, dating: false, profile: false })
    expect(await sees(b, a)).toEqual({ friends: false, dating: false, profile: false })

    // Discovery shows them to each other again, and with it their profiles. The request that
    // was waiting stays ended.
    await unblock(b, a)
    expect(await sees(a, b)).toEqual({ friends: true, dating: true, profile: true })
    expect(await sees(b, a)).toEqual({ friends: true, dating: true, profile: true })
  })

  it('keeps the chat and its messages, out of reach until the two connect again', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const conversationId = await f.conversation(a, b, [{ from: a, body: 'hello' }, { from: b, body: 'hi' }])

    await block(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect((await h.db.select({ id: conversations.id }).from(conversations)).map(row => row.id)).toEqual([conversationId])
    expect(await h.db.select().from(messages)).toHaveLength(2)

    await unblock(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await connectionState(h.db, b.id, a.id)).toEqual(NONE)

    // Either may ask again. That starts the connection over, and accepting reopens the same chat.
    expect(await ask(b, a)).toEqual({ status: 'sent', conversationId: null })
    expect(await h.db.transaction(tx => acceptConnection(h.deps, tx, { actorId: a.id, otherId: b.id }))).toEqual({ status: 'connected', conversationId })
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(true)
    expect(await h.db.select().from(messages)).toHaveLength(2)
  })

  it('refuses a new request for as long as it stands, in either direction', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await block(a, b)
    await expect(ask(a, b)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    await expect(ask(b, a)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
  })
})

describe('requests that arrive at the same moment', () => {
  it('a block and a connection request leave no request standing, whichever lands first', async () => {
    for (const blockFirst of [true, false, true, false, true, false]) {
      const [a, b] = [await f.friend(), await f.friend()]
      const asking = () => ask(b, a).then(state => state.status, (error: { code?: string }) => error.code)
      const [placed, asked] = await atOnce(blockFirst, () => block(a, b), asking)

      expect(placed.status).toBe(200)
      const request = await connectionOf(a, b)
      if (asked === 'sent') expect(request?.revokedAt).toBeInstanceOf(Date)
      else expect([asked, request]).toEqual(['connection_unavailable', undefined])
      // Lifting the block does not bring a request back that the block ended.
      await unblock(a, b)
      expect(await connectionState(h.db, a.id, b.id)).toEqual(NONE)
      expect(await connectionState(h.db, b.id, a.id)).toEqual(NONE)
    }
  })

  it('two people blocking each other both succeed', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    const [mine, theirs] = await Promise.all([block(a, b), block(b, a)])
    expect(answer(mine)).toEqual({ status: 200, body: { userId: b.id, blocked: true } })
    expect(answer(theirs)).toEqual({ status: 200, body: { userId: a.id, blocked: true } })
    expect((await h.db.select().from(blocks)).map(row => row.blockerId).sort()).toEqual([a.id, b.id].sort())
    expect((await connectionOf(a, b))?.revokedAt).toBeInstanceOf(Date)
    expect(told()).toEqual([bothTold(a, b), bothTold(a, b)])
  })

  it('a block and an unblock by the same person end the connection in either order', async () => {
    for (const blockFirst of [true, false, true, false]) {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await f.connect(a, b)
      const [placed, lifted] = await atOnce(blockFirst, () => block(a, b), () => unblock(a, b))

      expect([placed.status, lifted.status]).toEqual([200, 204])
      const standing = (await h.db.select().from(blocks).where(eq(blocks.blockerId, a.id))).length === 1
      expect((await blockState(a, b)).body).toEqual({ userId: b.id, blocked: standing })
      expect((await connectionOf(a, b))?.revokedAt).toBeInstanceOf(Date)
      expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    }
  })

  it('one person lifting a block while the other places one leaves the two cut off', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await block(a, b)
    const [lifted, placed] = await Promise.all([unblock(a, b), block(b, a)])
    expect([lifted.status, placed.status]).toEqual([204, 200])
    expect(await h.db.select({ blockerId: blocks.blockerId, blockedId: blocks.blockedId }).from(blocks)).toEqual([{ blockerId: b.id, blockedId: a.id }])
    expect(await isBlocked(h.db, a.id, b.id)).toBe(true)
  })

  it('a block and the deletion of the blocked account never fail, and leave no block behind', async () => {
    for (const blockFirst of [true, false, true, false]) {
      const [a, b] = [await h.user(), await h.user()]
      const [placed] = await atOnce(blockFirst, () => block(a, b), () => deleteUser(h.db, b.id))
      expect([200, 404]).toContain(placed.status)
      expect(await h.db.select().from(blocks)).toEqual([])
    }
  })
})
