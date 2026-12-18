import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { ConnectionStateSchema } from '../../../shared/connections.js'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { CAMPUS, createFixtures, milesNorth, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const ask = (actor: TestUser, target: { id: string }) => h.request('POST', `/api/friends/requests/${target.id}`, { token: actor.token })
const between = async (a: TestUser, b: TestUser) => (await h.db.select().from(connections)
  .where(and(eq(connections.userA, a.id < b.id ? a.id : b.id), eq(connections.userB, a.id < b.id ? b.id : a.id))))[0]
const sentBy = async (user: TestUser) => (await h.db.select().from(sentConnectionRequests).where(eq(sentConnectionRequests.userId, user.id))).length

describe('POST /api/friends/requests/:userId', () => {
  it('needs a session', async () => {
    expect((await h.request('POST', `/api/friends/requests/${crypto.randomUUID()}`)).status).toBe(401)
  })

  it('refuses a target that is not an id, and the actor themself', async () => {
    const actor = await f.friend()
    const malformed = await h.request('POST', '/api/friends/requests/someone', { token: actor.token })
    expect(malformed.status).toBe(400)
    expect(malformed.body.error.code).toBe('invalid_request')
    const self = await ask(actor, actor)
    expect(self.status).toBe(400)
    expect(self.body.error.code).toBe('invalid_target')
  })

  it('sends a Friends request that waits for the other person', async () => {
    const [actor, target] = [await f.friend(), await f.friend()]
    const sent = await ask(actor, target)
    expect(sent.status).toBe(200)
    expect(sent.body).toEqual({ status: 'sent', conversationId: null })
    expect(ConnectionStateSchema.safeParse(sent.body).success).toBe(true)
    expect(await between(actor, target)).toMatchObject({ status: 'pending', initiatedBy: actor.id, mode: 'friends' })
    expect(await sentBy(actor)).toBe(1)
  })

  it('reads the target id in any case', async () => {
    const [actor, target] = [await f.friend(), await f.friend()]
    expect((await ask(actor, { id: target.id.toUpperCase() })).body.status).toBe('sent')
  })

  it('changes nothing when asked again', async () => {
    const [actor, target] = [await f.friend(), await f.friend()]
    await ask(actor, target)
    const again = await ask(actor, target)
    expect(again.status).toBe(200)
    expect(again.body).toEqual({ status: 'sent', conversationId: null })
    expect(await sentBy(actor)).toBe(1)
  })

  it('connects two people at once when each asks the other', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await ask(a, b)
    const mutual = await ask(b, a)
    expect(mutual.status).toBe(200)
    expect(mutual.body.status).toBe('connected')
    expect(mutual.body.conversationId).toEqual(expect.any(String))
    expect(await between(a, b)).toMatchObject({ status: 'accepted', initiatedBy: a.id, mode: 'friends' })
    // Answering a request is not sending one.
    expect(await sentBy(b)).toBe(0)
    expect((await ask(a, b)).body).toEqual(mutual.body)
  })

  it('leaves one connection when both ask at the same moment', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    const answers = await Promise.all([ask(a, b), ask(b, a)])
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    expect(answers.map(answer => answer.body.status).sort()).toEqual(['connected', 'sent'])
    expect(await between(a, b)).toMatchObject({ status: 'accepted' })
  })

  it.each([
    ['does not take part in Friends', () => f.onboarded()],
    ['has not started Friends', () => f.friend({ setupStarted: false })],
    ['is out of reach', () => f.friend({ at: milesNorth(CAMPUS, 40) })],
    ['looks for older people', () => f.friend({ ageMin: 30 })],
    ['takes part in Dating only', () => f.dater()],
  ] as [string, () => Promise<TestUser>][])('refuses a request to someone who %s', async (_name, make) => {
    const [actor, target] = [await f.friend(), await make()]
    const refused = await ask(actor, target)
    expect(refused.status).toBe(403)
    expect(refused.body.error.code).toBe('connection_unavailable')
    expect(await between(actor, target)).toBeUndefined()
    expect(await sentBy(actor)).toBe(0)
  })

  it('refuses a request from someone who does not take part in Friends', async () => {
    const [actor, target] = [await f.onboarded(), await f.friend()]
    expect((await ask(actor, target)).body.error.code).toBe('connection_unavailable')
  })

  it('refuses a request to nobody', async () => {
    const refused = await ask(await f.friend(), { id: crypto.randomUUID() })
    expect(refused.status).toBe(403)
    expect(refused.body.error.code).toBe('connection_unavailable')
  })

  it('refuses a request across a block, whoever placed it, and allows one once it is lifted', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.block(a, b)
    expect((await ask(a, b)).status).toBe(403)
    expect((await ask(b, a)).status).toBe(403)
    await h.db.delete(blocks).where(eq(blocks.blockerId, a.id))
    expect((await ask(b, a)).body).toEqual({ status: 'sent', conversationId: null })
  })

  it('does not take over a request or connection that began in Dating', async () => {
    const [a, b, c] = [await f.friend(), await f.friend(), await f.friend()]
    await f.request(b, a, 'dating')
    await f.connect(a, c, 'dating')
    for (const other of [b, c]) {
      const refused = await ask(a, other)
      expect(refused.status).toBe(409)
      expect(refused.body.error.code).toBe('connection_mode_conflict')
    }
    expect(await between(a, b)).toMatchObject({ status: 'pending', mode: 'dating' })
  })

  it('stops at ten requests in a day and says when the next one is possible', async () => {
    const actor = await f.friend()
    const targets = await Promise.all(Array.from({ length: 11 }, () => f.friend()))
    for (const target of targets.slice(0, 10)) expect((await ask(actor, target)).body.status).toBe('sent')
    const refused = await ask(actor, targets[10]!)
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatchObject({ code: 'request_limit', details: { limit: 10, used: 10, remaining: 0 } })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(await between(actor, targets[10]!)).toBeUndefined()
  })

  it('still lets a user at the limit answer someone who asked them', async () => {
    const actor = await f.friend()
    const targets = await Promise.all(Array.from({ length: 10 }, () => f.friend()))
    for (const target of targets) await ask(actor, target)
    const asker = await f.friend()
    await ask(asker, actor)
    expect((await ask(actor, asker)).body.status).toBe('connected')
  })

  it('takes the person out of both people\'s recommendations', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await ask(a, b)
    for (const viewer of [a, b]) {
      expect((await h.request('POST', '/api/friends/recommendations', { token: viewer.token, body: { excludedIds: [] } })).body.candidates).toEqual([])
    }
  })
})
