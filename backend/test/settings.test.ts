import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { isDiscoveryAllowed } from '../src/rules/discovery.js'
import { settings } from '../src/settings/schema.js'
import { createFixtures } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

const defaults = {
  notifications: true, availability: true, discoverable: true, location: false,
  messages: false, matches: false, friendsDiscovery: true, datingDiscovery: true,
}
const rows = (userId: string) => h.db.select().from(settings).where(eq(settings.userId, userId))

describe('GET /api/settings', () => {
  it('gives a user who has saved nothing the defaults at revision 0, and writes nothing', async () => {
    const user = await h.user()
    const read = await h.request('GET', '/api/settings', { token: user.token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ revision: 0, settings: defaults })
    expect(await rows(user.id)).toEqual([])
  })

  it('names the same defaults as the table gives a new row', async () => {
    const user = await h.user()
    await h.db.insert(settings).values({ userId: user.id })
    const read = await h.request('GET', '/api/settings', { token: user.token })
    expect(read.body).toEqual({ revision: 0, settings: defaults })
  })

  it('refuses a request without a session', async () => {
    const read = await h.request('GET', '/api/settings')
    expect(read.status).toBe(401)
    expect(read.body.error.code).toBe('unauthenticated')
  })
})

describe('PUT /api/settings', () => {
  it('creates the row at revision 1 with the first save and answers with what it stored', async () => {
    const user = await h.user()
    const chosen = { ...defaults, messages: true, location: true, datingDiscovery: false }
    const saved = await h.request('PUT', '/api/settings', { token: user.token, body: { expectedRevision: 0, settings: chosen } })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ revision: 1, settings: chosen })
    expect((await h.request('GET', '/api/settings', { token: user.token })).body).toEqual(saved.body)
    expect(await rows(user.id)).toMatchObject([{ revision: 1, ...chosen }])
  })

  it('moves the revision on with every save', async () => {
    const { token } = await h.user()
    await h.request('PUT', '/api/settings', { token, body: { expectedRevision: 0, settings: { ...defaults, matches: true } } })
    const second = await h.request('PUT', '/api/settings', { token, body: { expectedRevision: 1, settings: { ...defaults, notifications: false } } })
    expect(second.body).toEqual({ revision: 2, settings: { ...defaults, notifications: false } })
  })

  it('refuses a save made against an older revision and keeps what was stored', async () => {
    const { token } = await h.user()
    await h.request('PUT', '/api/settings', { token, body: { expectedRevision: 0, settings: { ...defaults, messages: true } } })
    const stale = await h.request('PUT', '/api/settings', { token, body: { expectedRevision: 0, settings: { ...defaults, discoverable: false } } })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await h.request('GET', '/api/settings', { token })).body).toEqual({ revision: 1, settings: { ...defaults, messages: true } })
  })

  it('refuses a save made against a revision that does not exist yet', async () => {
    const user = await h.user()
    const ahead = await h.request('PUT', '/api/settings', { token: user.token, body: { expectedRevision: 3, settings: defaults } })
    expect(ahead.status).toBe(409)
    expect(ahead.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 0 } })
    expect(await rows(user.id)).toEqual([])
  })

  it('lets one of two simultaneous first saves through', async () => {
    const user = await h.user()
    const save = (messages: boolean) => h.request('PUT', '/api/settings', { token: user.token, body: { expectedRevision: 0, settings: { ...defaults, messages } } })
    const answers = await Promise.all([save(true), save(false)])
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    const kept = answers.find(answer => answer.status === 200)!
    expect((await h.request('GET', '/api/settings', { token: user.token })).body).toEqual(kept.body)
    expect(kept.body.revision).toBe(1)
  })

  it('refuses a body that is not every switch and nothing else', async () => {
    const user = await h.user()
    const withoutOne = Object.fromEntries(Object.entries(defaults).filter(([name]) => name !== 'messages'))
    const bodies = [
      { expectedRevision: 0, settings: withoutOne },
      { expectedRevision: 0, settings: { ...defaults, plans: true } },
      { expectedRevision: 0, settings: { ...defaults, messages: 'yes' } },
      { expectedRevision: 0, settings: defaults, userId: user.id },
      { expectedRevision: -1, settings: defaults },
      { settings: defaults },
    ]
    for (const body of bodies) {
      const refused = await h.request('PUT', '/api/settings', { token: user.token, body })
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    expect(await rows(user.id)).toEqual([])
  })

  it('saves only the signed-in user’s settings', async () => {
    const [one, other] = [await h.user(), await h.user()]
    await h.request('PUT', '/api/settings', { token: one.token, body: { expectedRevision: 0, settings: { ...defaults, discoverable: false } } })
    expect((await h.request('GET', '/api/settings', { token: other.token })).body).toEqual({ revision: 0, settings: defaults })
    expect(await rows(other.id)).toEqual([])
  })

  it('switches off what the discovery rules read', async () => {
    const user = await f.onboarded()
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(true)
    await h.request('PUT', '/api/settings', { token: user.token, body: { expectedRevision: 0, settings: { ...defaults, discoverable: false } } })
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(false)
    await h.request('PUT', '/api/settings', { token: user.token, body: { expectedRevision: 1, settings: defaults } })
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(true)
  })

  it('refuses a request without a session', async () => {
    const saved = await h.request('PUT', '/api/settings', { body: { expectedRevision: 0, settings: defaults } })
    expect(saved.status).toBe(401)
    expect(saved.body.error.code).toBe('unauthenticated')
  })

  it('answers 429 once a user has saved thirty times in a minute', async () => {
    const { token } = await h.user()
    for (let revision = 0; revision < 30; revision++) {
      const saved = await h.request('PUT', '/api/settings', { token, body: { expectedRevision: revision, settings: { ...defaults, messages: revision % 2 === 0 } } })
      expect(saved.status).toBe(200)
    }
    const limited = await h.request('PUT', '/api/settings', { token, body: { expectedRevision: 30, settings: defaults } })
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
    expect((await h.request('GET', '/api/settings', { token })).body.revision).toBe(30)
  })
})
