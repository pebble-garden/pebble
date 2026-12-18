import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { CAMPUS, createFixtures, milesNorth, turns, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const ask = (actor: TestUser, target: { id: string }) => h.request('POST', `/api/dating/requests/${target.id}`, { token: actor.token })
const between = async (a: TestUser, b: TestUser) => (await h.db.select().from(connections)
  .where(and(eq(connections.userA, a.id < b.id ? a.id : b.id), eq(connections.userB, a.id < b.id ? b.id : a.id))))[0]
const sentBy = async (user: TestUser) => (await h.db.select().from(sentConnectionRequests).where(eq(sentConnectionRequests.userId, user.id))).length

describe('POST /api/dating/requests/:userId', () => {
  it('needs a session', async () => {
    expect((await h.request('POST', `/api/dating/requests/${crypto.randomUUID()}`)).status).toBe(401)
  })

  it('refuses a target that is not an id, and the actor themself', async () => {
    const actor = await f.dater()
    const malformed = await h.request('POST', '/api/dating/requests/someone', { token: actor.token })
    expect(malformed.status).toBe(400)
    expect(malformed.body.error.code).toBe('invalid_request')
    const self = await ask(actor, actor)
    expect(self.status).toBe(400)
    expect(self.body.error.code).toBe('invalid_target')
  })

  it('sends a Dating request that waits for the other person', async () => {
    const [actor, target] = [await f.dater(), await f.dater()]
    const sent = await ask(actor, target)
    expect(sent.status).toBe(200)
    expect(sent.body).toEqual({ status: 'sent', conversationId: null })
    expect(await between(actor, target)).toMatchObject({ status: 'pending', initiatedBy: actor.id, mode: 'dating' })
    expect(await sentBy(actor)).toBe(1)
    expect((await ask(actor, target)).body).toEqual({ status: 'sent', conversationId: null })
    expect(await sentBy(actor)).toBe(1)
  })

  it('connects two people at once when each likes the other', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    await ask(a, b)
    const mutual = await ask(b, a)
    expect(mutual.status).toBe(200)
    expect(mutual.body.status).toBe('connected')
    expect(mutual.body.conversationId).toEqual(expect.any(String))
    expect(await between(a, b)).toMatchObject({ status: 'accepted', initiatedBy: a.id, mode: 'dating' })
    expect(await sentBy(b)).toBe(0)
  })

  it('leaves one connection when both ask at the same moment', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    const answers = await Promise.all([ask(a, b), ask(b, a)])
    expect(answers.map(answer => answer.body.status).sort()).toEqual(['connected', 'sent'])
    expect(await between(a, b)).toMatchObject({ status: 'accepted', mode: 'dating' })
  })

  it.each([
    ['has Dating off', () => f.dater({ enabled: false })],
    ['takes part in Friends only', () => f.friend()],
    ['is 17', () => f.dater({ birthdate: turns(18, 1) })],
    ['has no photo', () => f.dater({ photo: false })],
    ['is out of reach', () => f.dater({ at: milesNorth(CAMPUS, 40) })],
    ['looks for older people', () => f.dater({ ageMin: 30 })],
    ['is of a gender the actor does not look for', () => f.dater({ gender: 'Man', sexuality: 'Bisexual' })],
    ['does not look for the actor\'s gender', () => f.dater({ gender: 'Woman', sexuality: 'Straight' })],
    ['switched off Dating discovery', async () => {
      const user = await f.dater()
      await f.saveSettings(user, { datingDiscovery: false })
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('refuses a request to someone who %s', async (_name, make) => {
    const [actor, target] = [await f.dater({ gender: 'Woman', sexuality: 'Lesbian' }), await make()]
    const refused = await ask(actor, target)
    expect(refused.status).toBe(403)
    expect(refused.body.error.code).toBe('connection_unavailable')
    expect(await between(actor, target)).toBeUndefined()
    expect(await sentBy(actor)).toBe(0)
  })

  it('refuses a request from someone who has Dating off, and to nobody', async () => {
    const [paused, target] = [await f.dater({ enabled: false }), await f.dater()]
    expect((await ask(paused, target)).body.error.code).toBe('connection_unavailable')
    expect((await ask(target, { id: crypto.randomUUID() })).status).toBe(403)
  })

  it('refuses a request across a block, whoever placed it', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    await f.block(a, b)
    expect((await ask(a, b)).status).toBe(403)
    expect((await ask(b, a)).status).toBe(403)
    await h.db.delete(blocks).where(eq(blocks.blockerId, a.id))
    expect((await ask(a, b)).body.status).toBe('sent')
  })

  it('does not take over a request or connection that began in Friends, or before modes were recorded', async () => {
    const [a, friend, asker, old] = [await f.dater(), await f.dater(), await f.dater(), await f.dater()]
    await f.connect(a, friend, 'friends')
    await f.request(asker, a, 'friends')
    await f.connect(a, old, null)
    for (const other of [friend, asker, old]) {
      const refused = await ask(a, other)
      expect(refused.status).toBe(409)
      expect(refused.body.error.code).toBe('connection_mode_conflict')
    }
    expect(await between(a, asker)).toMatchObject({ status: 'pending', mode: 'friends' })
  })

  it('counts Dating and Friends requests against the same ten a day', async () => {
    const actor = await f.dater()
    await f.inFriends(actor)
    const friends = await Promise.all(Array.from({ length: 5 }, () => f.friend()))
    const dates = await Promise.all(Array.from({ length: 6 }, () => f.dater()))
    for (const target of friends) expect((await h.request('POST', `/api/friends/requests/${target.id}`, { token: actor.token })).body.status).toBe('sent')
    for (const target of dates.slice(0, 5)) expect((await ask(actor, target)).body.status).toBe('sent')
    const refused = await ask(actor, dates[5]!)
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatchObject({ code: 'request_limit', details: { limit: 10, used: 10, remaining: 0 } })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
  })

  it('takes the person out of both people\'s recommendations', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    await ask(a, b)
    for (const viewer of [a, b]) {
      expect((await h.request('POST', '/api/dating/recommendations', { token: viewer.token, body: { excludedIds: [] } })).body.candidates).toEqual([])
    }
  })
})
