import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { FriendsSearchPreferencesSchema } from '../../../shared/friends-search-preferences.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const PATH = '/api/friends/preferences'
const save = (values: Record<string, unknown> = {}) => ({ expectedRevision: 0, ageMin: 18, ageMax: 30, radiusMiles: 15, goals: ['Study partners'], searchLocationId: null, ...values })
const stored = async (userId: string) => (await h.db.select().from(friendsPreferences).where(eq(friendsPreferences.userId, userId)))[0]

describe('GET /api/friends/preferences', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', PATH)).status).toBe(401)
  })

  it('answers no preferences at revision 0 before the first save', async () => {
    const { token } = await h.user()
    const read = await h.request('GET', PATH, { token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ revision: 0, preferences: null })
  })

  it('answers only the signed-in user\'s own preferences', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await h.request('PUT', PATH, { token: a.token, body: save() })
    expect((await h.request('GET', PATH, { token: b.token })).body).toEqual({ revision: 0, preferences: null })
  })

  it('names the search area and says whether it can still be used', async () => {
    const user = await f.onboarded()
    const area = await f.inFriends(user)
    const read = await h.request('GET', PATH, { token: user.token })
    expect(read.body).toEqual({ revision: 1, preferences: { ageMin: 18, ageMax: 99, radiusMiles: 25, goals: [], searchArea: { id: area.id, areaLabel: 'Stony Brook', usable: true } } })
    expect(FriendsSearchPreferencesSchema.safeParse(read.body).success).toBe(true)

    await h.db.update(searchLocations).set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, area.id))
    expect((await h.request('GET', PATH, { token: user.token })).body.preferences.searchArea).toEqual({ id: area.id, areaLabel: 'Stony Brook', usable: false })
  })

  it('says an area that started from the device is unusable once the location setting is off', async () => {
    const user = await f.onboarded()
    await f.saveSettings(user, { location: true })
    const area = await f.searchLocation(user, 'friends', { origin: 'device-assisted' })
    await h.request('PUT', PATH, { token: user.token, body: save({ searchLocationId: area.id }) })
    expect((await h.request('GET', PATH, { token: user.token })).body.preferences.searchArea.usable).toBe(true)
    await f.saveSettings(user, { location: false })
    expect((await h.request('GET', PATH, { token: user.token })).body.preferences.searchArea.usable).toBe(false)
  })

  it('has no search area once the chosen one is deleted', async () => {
    const user = await f.onboarded()
    const area = await f.inFriends(user)
    await h.db.delete(searchLocations).where(eq(searchLocations.id, area.id))
    expect((await h.request('GET', PATH, { token: user.token })).body.preferences.searchArea).toBeNull()
  })
})

describe('PUT /api/friends/preferences', () => {
  it('needs a session', async () => {
    expect((await h.request('PUT', PATH, { body: save() })).status).toBe(401)
  })

  it('saves the first preferences at revision 1 and each later save one further', async () => {
    const { token } = await h.user()
    const first = await h.request('PUT', PATH, { token, body: save() })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ revision: 1, preferences: { ageMin: 18, ageMax: 30, radiusMiles: 15, goals: ['Study partners'], searchArea: null } })
    const second = await h.request('PUT', PATH, { token, body: save({ expectedRevision: 1, ageMin: 21, ageMax: 99, radiusMiles: 100, goals: [] }) })
    expect(second.body).toEqual({ revision: 2, preferences: { ageMin: 21, ageMax: 99, radiusMiles: 100, goals: [], searchArea: null } })
    expect((await h.request('GET', PATH, { token })).body).toEqual(second.body)
  })

  it('keeps goals exactly as written and in the order given', async () => {
    const { token } = await h.user()
    const goals = ['Gym buddy', ' gym buddy ', 'Études ensemble']
    expect((await h.request('PUT', PATH, { token, body: save({ goals }) })).body.preferences.goals).toEqual(goals)
  })

  it('points the preferences at a search area the user chose for Friends', async () => {
    const user = await h.user()
    const area = await f.searchLocation(user, 'friends')
    const saved = await h.request('PUT', PATH, { token: user.token, body: save({ searchLocationId: area.id }) })
    expect(saved.status).toBe(200)
    expect(saved.body.preferences.searchArea).toEqual({ id: area.id, areaLabel: 'Stony Brook', usable: true })
    const cleared = await h.request('PUT', PATH, { token: user.token, body: save({ expectedRevision: 1 }) })
    expect(cleared.body.preferences.searchArea).toBeNull()
  })

  it('does not start Friends discovery, and leaves it started once it is', async () => {
    const user = await f.onboarded()
    const area = await f.searchLocation(user, 'friends')
    await h.request('PUT', PATH, { token: user.token, body: save({ searchLocationId: area.id }) })
    expect((await stored(user.id))!.setupStarted).toBe(false)
    expect((await h.request('GET', '/api/friends/status', { token: user.token })).body.eligible).toBe(false)

    await h.db.update(friendsPreferences).set({ setupStarted: true }).where(eq(friendsPreferences.userId, user.id))
    await h.request('PUT', PATH, { token: user.token, body: save({ expectedRevision: 1, searchLocationId: null }) })
    expect((await stored(user.id))!.setupStarted).toBe(true)
  })

  it('refuses a save made against an older revision and changes nothing', async () => {
    const { token } = await h.user()
    await h.request('PUT', PATH, { token, body: save() })
    const stale = await h.request('PUT', PATH, { token, body: save({ radiusMiles: 50 }) })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await h.request('GET', PATH, { token })).body).toMatchObject({ revision: 1, preferences: { radiusMiles: 15 } })
  })

  it('refuses a first save that expects preferences to exist already', async () => {
    const { token } = await h.user()
    const ahead = await h.request('PUT', PATH, { token, body: save({ expectedRevision: 2 }) })
    expect(ahead.status).toBe(409)
    expect(ahead.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 0 } })
  })

  it('lets one of two saves made at once through', async () => {
    const { token } = await h.user()
    const results = await Promise.all([15, 40].map(radiusMiles => h.request('PUT', PATH, { token, body: save({ radiusMiles }) })))
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const winner = results.find(result => result.status === 200)!
    expect((await h.request('GET', PATH, { token })).body).toEqual(winner.body)
  })

  it.each([
    ['belongs to someone else', async () => (await f.searchLocation(await h.user(), 'friends')).id],
    ['was chosen for Dating', async (user: TestUser) => (await f.searchLocation(user, 'dating')).id],
    ['does not exist', async () => crypto.randomUUID()],
    ['has expired', async (user: TestUser) => {
      const area = await f.searchLocation(user, 'friends')
      await h.db.update(searchLocations).set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, area.id))
      return area.id
    }],
    ['started from the device while the location setting is off', async (user: TestUser) => (await f.searchLocation(user, 'friends', { origin: 'device-assisted' })).id],
  ] as [string, (user: TestUser) => Promise<string>][])('refuses a search area that %s and saves nothing', async (_name, locationFor) => {
    const user = await h.user()
    await h.request('PUT', PATH, { token: user.token, body: save() })
    const refused = await h.request('PUT', PATH, { token: user.token, body: save({ expectedRevision: 1, radiusMiles: 50, searchLocationId: await locationFor(user) }) })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('search_area_unavailable')
    expect((await h.request('GET', PATH, { token: user.token })).body).toMatchObject({ revision: 1, preferences: { radiusMiles: 15, searchArea: null } })
  })

  it.each([
    ['a minimum age above the maximum', { ageMin: 31, ageMax: 30 }],
    ['an age under 18', { ageMin: 17 }],
    ['an age over 99', { ageMax: 100 }],
    ['a radius of 0', { radiusMiles: 0 }],
    ['a radius over 100', { radiusMiles: 101 }],
    ['a radius that is not whole', { radiusMiles: 1.5 }],
    ['more than 20 goals', { goals: Array.from({ length: 21 }, (_, index) => `Goal ${index}`) }],
    ['the same goal twice', { goals: ['Hiking', 'Hiking'] }],
    ['a blank goal', { goals: ['   '] }],
    ['a goal over 120 characters', { goals: ['x'.repeat(121)] }],
    ['a search area id that is not an id', { searchLocationId: 'campus' }],
    ['a negative revision', { expectedRevision: -1 }],
    ['a field it does not know', { setupStarted: true }],
  ])('refuses %s', async (_name, values) => {
    const { id, token } = await h.user()
    const refused = await h.request('PUT', PATH, { token, body: save(values) })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
    expect(await stored(id)).toBeUndefined()
  })

  it('refuses a save that leaves a field out', async () => {
    const { token } = await h.user()
    const incomplete: Partial<ReturnType<typeof save>> = save()
    delete incomplete.goals
    expect((await h.request('PUT', PATH, { token, body: incomplete })).body.error.code).toBe('invalid_request')
  })

  it('stops a user who saves too often', async () => {
    const { token } = await h.user()
    for (let attempt = 0; attempt < 30; attempt++) await h.request('PUT', PATH, { token, body: {} })
    const limited = await h.request('PUT', PATH, { token, body: save() })
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
  })
})
