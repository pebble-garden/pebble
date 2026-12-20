import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { DatingStatusSchema } from '../../../shared/dating-live.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { createFixtures, turns, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const status = async (user: TestUser) => (await h.request('GET', '/api/dating/status', { token: user.token })).body
const turn = (user: TestUser, enabled: boolean, expectedRevision = 1) => h.request('PUT', '/api/dating/enabled', { token: user.token, body: { expectedRevision, enabled } })
const stored = async (user: TestUser) => (await h.db.select().from(datingProfiles).where(eq(datingProfiles.userId, user.id)))[0]
const change = (user: TestUser, values: Partial<typeof datingProfiles.$inferInsert>) => h.db.update(datingProfiles).set(values).where(eq(datingProfiles.userId, user.id))
const expire = (locationId: string) => h.db.update(searchLocations)
  .set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, locationId))

/** People who lack one thing Dating asks for, each made with Dating switched on or off as asked. */
const lacking: [string, string, (enabled: boolean) => Promise<TestUser>][] = [
  ['is 17', 'age', enabled => f.dater({ enabled, birthdate: turns(18, 1) })],
  ['switched off being discoverable', 'discovery_off', async enabled => {
    const user = await f.dater({ enabled })
    await f.saveSettings(user, { discoverable: false })
    return user
  }],
  ['switched off Dating discovery', 'discovery_off', async enabled => {
    const user = await f.dater({ enabled })
    await f.saveSettings(user, { datingDiscovery: false })
    return user
  }],
  ['left a detail empty', 'profile', async enabled => {
    const user = await f.dater({ enabled })
    await change(user, { style: '' })
    return user
  }],
  ['has not said who they want to meet', 'profile', enabled => f.dater({ enabled, gender: 'Nonbinary', sexuality: 'Queer' })],
  ['has saved no search', 'preferences', async enabled => {
    const user = await f.dater({ enabled })
    await change(user, { ageMin: null, ageMax: null, radiusMiles: null, searchLocationId: null })
    return user
  }],
  ['named no search area', 'preferences', async enabled => {
    const user = await f.dater({ enabled })
    await change(user, { searchLocationId: null })
    return user
  }],
  ['has a search area that expired', 'location', async enabled => {
    const user = await f.onboarded()
    await expire((await f.inDating(user, { enabled })).id)
    return user
  }],
  ['has no photo', 'unavailable', enabled => f.dater({ enabled, photo: false })],
  ['has no interest', 'unavailable', enabled => f.dater({ enabled, interests: [] })],
]

describe('GET /api/dating/status', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', '/api/dating/status')).status).toBe(401)
  })

  it('says someone who has everything in place and Dating on takes part', async () => {
    const user = await f.dater()
    const answer = await h.request('GET', '/api/dating/status', { token: user.token })
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ eligible: true, enabled: true, reason: null, profileReady: true, areaReady: true, revision: 1 })
    expect(DatingStatusSchema.safeParse(answer.body).success).toBe(true)
  })

  it('says Dating is paused when only the user\'s own choice is missing', async () => {
    expect(await status(await f.dater({ enabled: false }))).toEqual({ eligible: true, enabled: false, reason: 'paused', profileReady: true, areaReady: true, revision: 1 })
  })

  it('asks someone who has saved nothing for their Dating details', async () => {
    expect(await status(await f.onboarded())).toEqual({ eligible: false, enabled: false, reason: 'profile', profileReady: true, areaReady: false, revision: 0 })
  })

  it('turns away someone without a profile as not known to be an adult', async () => {
    expect(await status(await h.user())).toMatchObject({ eligible: false, reason: 'age', profileReady: false })
  })

  it('takes someone of 100: Dating has no upper age', async () => {
    expect(await status(await f.dater({ birthdate: turns(100) }))).toMatchObject({ eligible: true, reason: null })
  })

  it('is not put off by Friends discovery being off', async () => {
    const user = await f.dater()
    await f.saveSettings(user, { friendsDiscovery: false })
    expect(await status(user)).toMatchObject({ eligible: true, reason: null })
  })

  it.each(lacking)('says what is missing for someone who %s: %s', async (_name, reason, make) => {
    for (const enabled of [true, false]) {
      expect(await status(await make(enabled))).toMatchObject({ eligible: false, enabled, reason })
    }
  })

  it('asks for the location again when an area from the device loses the location setting', async () => {
    const user = await f.dater()
    await f.saveSettings(user, { location: true })
    await h.db.update(searchLocations).set({ origin: 'device-assisted' }).where(eq(searchLocations.userId, user.id))
    expect(await status(user)).toMatchObject({ eligible: true, areaReady: true })
    await f.saveSettings(user, { location: false })
    expect(await status(user)).toMatchObject({ eligible: false, reason: 'location', areaReady: false })
  })

  it('names the first thing that is missing', async () => {
    const minor = await f.dater({ birthdate: turns(18, 1), photo: false })
    await f.saveSettings(minor, { datingDiscovery: false })
    expect((await status(minor)).reason).toBe('age')

    const hidden = await f.dater({ photo: false })
    await f.saveSettings(hidden, { datingDiscovery: false })
    await change(hidden, { intent: '' })
    expect((await status(hidden)).reason).toBe('discovery_off')

    const unfinished = await f.dater({ photo: false })
    await change(unfinished, { intent: '', searchLocationId: null })
    expect((await status(unfinished)).reason).toBe('profile')

    const unplaced = await f.dater({ photo: false })
    await change(unplaced, { searchLocationId: null })
    expect((await status(unplaced)).reason).toBe('preferences')

    const lapsed = await f.onboarded({ photo: false })
    await expire((await f.inDating(lapsed)).id)
    expect((await status(lapsed)).reason).toBe('location')
  })
})

describe('PUT /api/dating/enabled', () => {
  it('needs a session', async () => {
    expect((await h.request('PUT', '/api/dating/enabled', { body: { expectedRevision: 0, enabled: false } })).status).toBe(401)
  })

  it.each([
    ['no revision', { enabled: true }],
    ['no choice', { expectedRevision: 1 }],
    ['a choice that is not yes or no', { expectedRevision: 1, enabled: 'yes' }],
    ['a field it does not know', { expectedRevision: 1, enabled: true, profile: {} }],
  ])('refuses %s', async (_name, body) => {
    const user = await f.dater({ enabled: false })
    const refused = await h.request('PUT', '/api/dating/enabled', { token: user.token, body })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
    expect((await stored(user))!.enabled).toBe(false)
  })

  it('switches Dating on for someone who has everything in place, and off again', async () => {
    const user = await f.dater({ enabled: false })
    const on = await turn(user, true)
    expect(on.status).toBe(200)
    expect(on.body).toEqual({ eligible: true, enabled: true, reason: null, profileReady: true, areaReady: true, revision: 2 })
    expect(await status(user)).toEqual(on.body)
    const off = await turn(user, false, 2)
    expect(off.body).toEqual({ eligible: true, enabled: false, reason: 'paused', profileReady: true, areaReady: true, revision: 3 })
    expect((await stored(user))!.enabled).toBe(false)
  })

  it('moves the revision on even when the choice was already that', async () => {
    const user = await f.dater()
    expect((await turn(user, true)).body).toMatchObject({ enabled: true, revision: 2 })
  })

  it('changes nothing else about the preferences', async () => {
    const user = await f.dater({ enabled: false, gender: 'Man', sexuality: 'Gay' })
    const before = await stored(user)
    await turn(user, true)
    const { enabled, revision, updatedAt, ...after } = (await stored(user))!
    expect({ enabled, revision }).toEqual({ enabled: true, revision: 2 })
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(before!.updatedAt.getTime())
    expect(after).toMatchObject({ gender: 'Man', sexuality: 'Gay', targetGenders: ['Man'], searchLocationId: before!.searchLocationId })
  })

  it('refuses a change made against an older revision', async () => {
    const user = await f.dater({ enabled: false })
    const stale = await turn(user, true, 0)
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await stored(user))!.enabled).toBe(false)
  })

  it('lets one of two changes made at once through', async () => {
    const user = await f.dater({ enabled: false })
    const results = await Promise.all([turn(user, true), turn(user, true)])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect(await stored(user)).toMatchObject({ enabled: true, revision: 2 })
  })

  it.each(lacking)('refuses to switch Dating on for someone who %s', async (_name, _reason, make) => {
    const user = await make(false)
    const refused = await turn(user, true)
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('dating_setup_required')
    expect(await stored(user)).toMatchObject({ enabled: false, revision: 1 })
  })

  it('refuses to switch Dating on for someone who has saved nothing', async () => {
    const user = await f.onboarded()
    const refused = await turn(user, true, 0)
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('dating_setup_required')
    expect(await stored(user)).toBeUndefined()
  })

  it.each(lacking)('always lets someone who %s switch Dating off', async (_name, reason, make) => {
    const user = await make(true)
    const off = await turn(user, false)
    expect(off.status).toBe(200)
    expect(off.body).toMatchObject({ eligible: false, enabled: false, reason, revision: 2 })
  })

  it('shows someone to the people they match once Dating is on, and no longer once it is off', async () => {
    const [viewer, user] = [await f.dater(), await f.dater({ enabled: false })]
    const seen = async () => ((await h.request('POST', '/api/dating/recommendations', { token: viewer.token, body: { excludedIds: [] } })).body.candidates as { id: string }[]).map(card => card.id)
    expect(await seen()).toEqual([])
    await turn(user, true)
    expect(await seen()).toEqual([user.id])
    await turn(user, false, 2)
    expect(await seen()).toEqual([])
  })

  it('stops a user who switches too often', async () => {
    const user = await f.dater()
    for (let attempt = 0; attempt < 30; attempt++) await h.request('PUT', '/api/dating/enabled', { token: user.token, body: {} })
    const limited = await turn(user, false)
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
  })
})
