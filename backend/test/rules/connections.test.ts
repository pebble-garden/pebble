import { and, eq, or, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../../src/conversations/schema.js'
import { pushOutbox } from '../../src/push/schema.js'
import type { Realtime, RealtimeEvent } from '../../src/realtime/hub.js'
import {
  acceptConnection, connectionState, contactAllowed, isContactAllowed, liveConnection, REQUEST_LIMIT, requestAllowance, requestConnection, revokeContact,
} from '../../src/rules/connections.js'
import type { DiscoveryMode } from '../../src/rules/location.js'
import { createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const published: { userIds: string[], event: RealtimeEvent }[] = []
const realtime: Realtime = { async publish(_db, userIds, event) { published.push({ userIds: [...userIds].sort(), event }) } }
const deps = { realtime }

const request = (actor: TestUser, target: TestUser, mode: DiscoveryMode = 'friends') =>
  h.db.transaction(tx => requestConnection(deps, tx, { actorId: actor.id, targetId: target.id, mode }))
const accept = (actor: TestUser, other: TestUser) =>
  h.db.transaction(tx => acceptConnection(deps, tx, { actorId: actor.id, otherId: other.id }))
const unblock = (blocker: TestUser, blocked: TestUser) =>
  h.db.delete(blocks).where(and(eq(blocks.blockerId, blocker.id), eq(blocks.blockedId, blocked.id)))
const pushesTo = async (user: TestUser) => (await h.db.select().from(pushOutbox).where(eq(pushOutbox.userId, user.id))).map(row => row.kind)
const connectionOf = async (a: TestUser, b: TestUser) => (await h.db.select().from(connections)
  .where(or(and(eq(connections.userA, a.id), eq(connections.userB, b.id)), and(eq(connections.userA, b.id), eq(connections.userB, a.id)))))[0]

describe('the state of a connection', () => {
  it('is none between strangers', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'none', conversationId: null })
  })

  it('is sent for the one who asked and incoming for the other', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.request(a, b)
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'sent', conversationId: null })
    expect(await connectionState(h.db, b.id, a.id)).toEqual({ status: 'incoming', conversationId: null })
  })

  it('is connected, with the chat, once accepted', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    const conversationId = await f.connect(a, b)
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'connected', conversationId })
    expect(await connectionState(h.db, b.id, a.id)).toEqual({ status: 'connected', conversationId })
  })

  it('is none for both once either blocks the other, and stays none after the unblock', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    await f.block(b, a)
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'none', conversationId: null })
    expect(await connectionState(h.db, b.id, a.id)).toEqual({ status: 'none', conversationId: null })
    await unblock(b, a)
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'none', conversationId: null })
  })
})

describe('contact', () => {
  it('is allowed between two connected people, in both directions', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(true)
    expect(await isContactAllowed(h.db, b.id, a.id)).toBe(true)
  })

  it('is refused to strangers and while a request is only pending', async () => {
    const [a, b, c] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.request(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await isContactAllowed(h.db, a.id, c.id)).toBe(false)
  })

  it('ends with a block and does not come back with the unblock', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    await f.block(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    await unblock(a, b)
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
  })

  it('is refused across a block even if the connection was never revoked', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    await h.db.insert(blocks).values({ blockerId: b.id, blockedId: a.id })
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await connectionState(h.db, a.id, b.id)).toEqual({ status: 'none', conversationId: null })
  })

  it('filters a listing of conversations and of connections', async () => {
    const [me, friend, blockedFriend, stranger] = [await f.onboarded(), await f.onboarded(), await f.onboarded(), await f.onboarded()]
    const open = await f.connect(me, friend)
    await f.connect(me, blockedFriend)
    await f.block(blockedFriend, me)
    await f.request(stranger, me)

    const inbox = await h.db.select({ id: conversations.id }).from(conversations).where(contactAllowed(conversations.userA, conversations.userB))
    expect(inbox.map(row => row.id)).toEqual([open])

    const standing = await h.db.select({ status: connections.status }).from(connections).where(liveConnection)
    expect(standing.map(row => row.status).sort()).toEqual(['accepted', 'pending'])
  })
})

describe('asking to connect', () => {
  it('leaves a request waiting, tells both, alerts the other and uses one of the day\'s requests', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.device(b)
    published.length = 0
    expect(await request(a, b)).toEqual({ status: 'sent', conversationId: null })
    expect(await connectionState(h.db, b.id, a.id)).toEqual({ status: 'incoming', conversationId: null })
    expect(await connectionOf(a, b)).toMatchObject({ status: 'pending', initiatedBy: a.id, mode: 'friends', revokedAt: null, respondedAt: null })
    expect(published).toEqual([{ userIds: [a.id, b.id].sort(), event: { event: 'changed' } }])
    expect(await pushesTo(b)).toEqual(['connection_request'])
    expect(await requestAllowance(h.db, a.id)).toMatchObject({ used: 1, remaining: REQUEST_LIMIT - 1, availableAt: null })
    expect(await requestAllowance(h.db, b.id)).toMatchObject({ used: 0 })
  })

  it('changes nothing when asked again', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await request(a, b)
    published.length = 0
    expect(await request(a, b)).toEqual({ status: 'sent', conversationId: null })
    expect(published).toEqual([])
    expect(await requestAllowance(h.db, a.id)).toMatchObject({ used: 1 })
  })

  it('connects the two at once when the other had already asked', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.device(a)
    await request(a, b)
    published.length = 0
    const state = await request(b, a)
    expect(state.status).toBe('connected')
    expect(state.conversationId).toEqual(expect.any(String))
    expect(await connectionState(h.db, a.id, b.id)).toEqual(state)
    expect(await connectionOf(a, b)).toMatchObject({ status: 'accepted', initiatedBy: a.id, respondedAt: expect.any(Date) })
    const members = await h.db.select().from(conversationParticipants).where(eq(conversationParticipants.conversationId, state.conversationId!))
    expect(members.map(row => row.userId).sort()).toEqual([a.id, b.id].sort())
    expect(published).toEqual([{ userIds: [a.id, b.id].sort(), event: { event: 'changed' } }])
    expect(await pushesTo(a)).toEqual(['connection_accepted'])
    // Accepting is free: only the one who asked first used a request.
    expect(await requestAllowance(h.db, b.id)).toMatchObject({ used: 0 })
    expect(await request(a, b)).toEqual(state)
  })

  it('is refused to oneself', async () => {
    const a = await f.friend()
    await expect(request(a, a)).rejects.toMatchObject({ status: 400, code: 'invalid_target' })
  })

  it('is refused when the mode\'s pair rule fails, and leaves nothing behind', async () => {
    const [a, outsider, dater] = [await f.friend(), await f.onboarded(), await f.dater()]
    await expect(request(a, outsider)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    await expect(request(a, dater)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    await expect(request(a, dater, 'dating')).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    expect(await h.db.select().from(connections)).toEqual([])
    expect(await requestAllowance(h.db, a.id)).toMatchObject({ used: 0 })
  })

  it('is refused across a block, in either direction', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.block(b, a)
    await expect(request(a, b)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    await expect(request(b, a)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
  })

  it('starts over after a block that has been lifted', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const conversationId = await f.conversation(a, b, [{ from: a, body: 'hello' }, { from: b, body: 'hi' }])
    await f.block(a, b)
    await unblock(a, b)

    expect(await request(b, a)).toEqual({ status: 'sent', conversationId: null })
    expect(await connectionOf(a, b)).toMatchObject({ status: 'pending', initiatedBy: b.id, revokedAt: null })
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(false)
    // The chat they had comes back, with its history, once they are connected again.
    expect(await accept(a, b)).toEqual({ status: 'connected', conversationId })
    expect((await h.db.select().from(messages).where(eq(messages.conversationId, conversationId))).map(row => row.body).sort()).toEqual(['hello', 'hi'])
    expect(await h.db.select().from(conversations)).toHaveLength(1)
  })

  it('in Dating records the mode and needs the Dating pair rule', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    expect(await request(a, b, 'dating')).toEqual({ status: 'sent', conversationId: null })
    expect(await connectionOf(a, b)).toMatchObject({ mode: 'dating' })
    await expect(request(a, b, 'friends')).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
  })

  it('does not let one mode take over what began in the other', async () => {
    const both = async () => { const user = await f.friend(); await f.inDating(user); return user }
    const [a, b, c, d] = [await both(), await both(), await both(), await both()]
    await request(a, b, 'friends')
    await expect(request(b, a, 'dating')).rejects.toMatchObject({ status: 409, code: 'connection_mode_conflict' })
    await request(c, d, 'dating')
    await expect(request(d, c, 'friends')).rejects.toMatchObject({ status: 409, code: 'connection_mode_conflict' })
    expect(await connectionState(h.db, a.id, b.id)).toMatchObject({ status: 'sent' })
    expect(await connectionState(h.db, c.id, d.id)).toMatchObject({ status: 'sent' })

    // A connection from before modes were recorded counts as begun outside Dating.
    const [e, g] = [await both(), await both()]
    await f.request(e, g, null)
    await expect(request(g, e, 'dating')).rejects.toMatchObject({ status: 409, code: 'connection_mode_conflict' })
    expect(await request(g, e, 'friends')).toMatchObject({ status: 'connected' })
    expect(await connectionOf(e, g)).toMatchObject({ mode: null })
  })
})

describe('the daily request limit', () => {
  it('refuses the eleventh request in 24 hours and says when one comes free', async () => {
    const actor = await f.friend()
    const targets = []
    for (let n = 0; n < REQUEST_LIMIT + 1; n++) targets.push(await f.friend())
    for (const target of targets.slice(0, REQUEST_LIMIT)) await request(actor, target)

    const allowance = await requestAllowance(h.db, actor.id)
    expect(allowance).toMatchObject({ limit: 10, used: 10, remaining: 0 })
    const [oldest] = await h.db.select({ at: sql<Date>`min(${sentConnectionRequests.createdAt})` }).from(sentConnectionRequests)
    expect(allowance.availableAt!.getTime()).toBe(new Date(oldest!.at).getTime() + 24 * 60 * 60 * 1000)

    const refused = await request(actor, targets[REQUEST_LIMIT]!).catch((error: unknown) => error)
    expect(refused).toMatchObject({ status: 429, code: 'request_limit', details: { limit: 10, used: 10, remaining: 0 } })
    expect(Number((refused as { headers: Record<string, string> }).headers['Retry-After'])).toBeGreaterThan(0)
    expect(await connectionState(h.db, actor.id, targets[REQUEST_LIMIT]!.id)).toMatchObject({ status: 'none' })
  })

  it('still lets a user with none left accept a request', async () => {
    const [actor, admirer] = [await f.friend(), await f.friend()]
    await h.db.insert(sentConnectionRequests).values(Array.from({ length: REQUEST_LIMIT }, () => ({ userId: actor.id })))
    await request(admirer, actor)
    expect(await request(actor, admirer)).toMatchObject({ status: 'connected' })
  })

  it('counts a request for 24 hours, whatever became of it', async () => {
    const [actor, target] = [await f.friend(), await f.friend()]
    await h.db.insert(sentConnectionRequests).values(Array.from({ length: REQUEST_LIMIT }, () => ({ userId: actor.id })))
    await expect(request(actor, target)).rejects.toMatchObject({ code: 'request_limit' })
    await h.db.update(sentConnectionRequests).set({ createdAt: sql`now() - interval '24 hours 1 second'` })
      .where(eq(sentConnectionRequests.id, sql`(select min(id) from sent_connection_requests)`))
    expect(await requestAllowance(h.db, actor.id)).toMatchObject({ used: 9, remaining: 1, availableAt: null })
    expect(await request(actor, target)).toMatchObject({ status: 'sent' })
  })

  it('holds when two requests race for the last one', async () => {
    const [actor, first, second] = [await f.friend(), await f.friend(), await f.friend()]
    await h.db.insert(sentConnectionRequests).values(Array.from({ length: REQUEST_LIMIT - 1 }, () => ({ userId: actor.id })))
    const outcomes = await Promise.allSettled([request(actor, first), request(actor, second)])
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(outcomes.find(outcome => outcome.status === 'rejected')).toMatchObject({ reason: { code: 'request_limit' } })
    expect(await requestAllowance(h.db, actor.id)).toMatchObject({ used: 10 })
  })
})

describe('accepting a request', () => {
  it('connects the two, opens their chat, tells both and alerts the one who asked', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.device(a)
    await f.request(a, b)
    published.length = 0
    const state = await accept(b, a)
    expect(state).toEqual({ status: 'connected', conversationId: expect.any(String) })
    expect(await isContactAllowed(h.db, a.id, b.id)).toBe(true)
    expect(published).toEqual([{ userIds: [a.id, b.id].sort(), event: { event: 'changed' } }])
    expect(await pushesTo(a)).toEqual(['connection_accepted'])
    expect(await accept(b, a)).toEqual(state)
  })

  it('is refused when there is no request from that person', async () => {
    const [a, b, c] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(a, b)
    await expect(accept(a, b)).rejects.toMatchObject({ status: 409, code: 'no_incoming_request' })
    await expect(accept(a, c)).rejects.toMatchObject({ status: 409, code: 'no_incoming_request' })
    await expect(accept(a, a)).rejects.toMatchObject({ status: 400, code: 'invalid_target' })
    expect(await connectionState(h.db, a.id, b.id)).toMatchObject({ status: 'sent' })
  })

  it('is refused once either has blocked the other, also after the unblock', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.request(a, b)
    await f.block(a, b)
    await expect(accept(b, a)).rejects.toMatchObject({ status: 409, code: 'no_incoming_request' })
    await unblock(a, b)
    await expect(accept(b, a)).rejects.toMatchObject({ status: 409, code: 'no_incoming_request' })
  })

  it('is refused unless both are still discoverable', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.request(a, b)
    await f.saveSettings(a, { discoverable: false })
    await expect(accept(b, a)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    await f.saveSettings(a, { discoverable: true })
    await f.ban(b)
    await expect(accept(b, a)).rejects.toMatchObject({ status: 403, code: 'connection_unavailable' })
    expect(await connectionState(h.db, a.id, b.id)).toMatchObject({ status: 'sent' })
  })
})

describe('revoking contact', () => {
  it('ends a connection or a request and reports that it did', async () => {
    const [a, b, c] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    await f.request(c, a)
    expect(await h.db.transaction(tx => revokeContact(tx, b.id, a.id))).toBe(true)
    expect(await h.db.transaction(tx => revokeContact(tx, a.id, c.id))).toBe(true)
    expect(await connectionState(h.db, a.id, b.id)).toMatchObject({ status: 'none' })
    expect(await connectionState(h.db, c.id, a.id)).toMatchObject({ status: 'none' })
    expect((await connectionOf(a, b))?.revokedAt).toBeInstanceOf(Date)
  })

  it('reports nothing to end between strangers, and the second time', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    expect(await h.db.transaction(tx => revokeContact(tx, a.id, b.id))).toBe(false)
    await f.connect(a, b)
    expect(await h.db.transaction(tx => revokeContact(tx, a.id, b.id))).toBe(true)
    expect(await h.db.transaction(tx => revokeContact(tx, a.id, b.id))).toBe(false)
  })
})

describe('deleting an account', () => {
  it('takes its connections, conversations and messages with it', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.conversation(a, b, [{ from: a, body: 'hello' }, { from: b, body: 'hi' }])
    await h.db.execute(sql`delete from users where id = ${a.id}`)
    expect(await h.db.select().from(connections)).toEqual([])
    expect(await h.db.select().from(conversations)).toEqual([])
    expect(await h.db.select().from(messages)).toEqual([])
  })
})
