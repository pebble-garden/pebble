import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { FriendsStatusSchema } from '../../../shared/friends-discovery.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profiles } from '../../src/profile/schema.js'
import { createFixtures, turns, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const status = async (user: TestUser) => (await h.request('GET', '/api/friends/status', { token: user.token })).body
const expire = (locationId: string) => h.db.update(searchLocations)
  .set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, locationId))
const started = async (user: TestUser) => (await h.db.select().from(friendsPreferences).where(eq(friendsPreferences.userId, user.id)))[0]?.setupStarted

describe('GET /api/friends/status', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', '/api/friends/status')).status).toBe(401)
  })

  it('says a user who takes part in Friends is eligible', async () => {
    const user = await f.friend()
    const read = await h.request('GET', '/api/friends/status', { token: user.token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ eligible: true, reason: null, profileReady: true, areaReady: true })
    expect(FriendsStatusSchema.safeParse(read.body).success).toBe(true)
  })

  it('asks a user who has not onboarded for a profile', async () => {
    expect(await status(await h.user())).toEqual({ eligible: false, reason: 'profile', profileReady: false, areaReady: false })
  })

  it('asks for a profile when the birthdate is missing', async () => {
    const user = await f.friend()
    await h.db.update(profiles).set({ birthdate: null }).where(eq(profiles.userId, user.id))
    expect(await status(user)).toMatchObject({ eligible: false, reason: 'profile' })
  })

  it.each([['17', turns(18, 1)], ['100', turns(100)]])('turns away a user aged %s', async (_age, birthdate) => {
    const user = await f.friend({ birthdate })
    expect(await status(user)).toMatchObject({ eligible: false, reason: 'age' })
  })

  it('takes a user aged 99', async () => {
    expect(await status(await f.friend({ birthdate: turns(100, 1) }))).toMatchObject({ eligible: true, reason: null })
  })

  it.each([['being discoverable', { discoverable: false }], ['Friends discovery', { friendsDiscovery: false }]])('says discovery is off when the user switched off %s', async (_name, values) => {
    const user = await f.friend()
    await f.saveSettings(user, values)
    expect(await status(user)).toEqual({ eligible: false, reason: 'discovery_off', profileReady: true, areaReady: true })
  })

  it('is not put off by Dating discovery being off', async () => {
    const user = await f.friend()
    await f.saveSettings(user, { datingDiscovery: false })
    expect(await status(user)).toMatchObject({ eligible: true, reason: null })
  })

  it.each([['an interest', { interests: [] }], ['a photo', { photo: false }]])('asks for a profile when there is not %s', async (_name, options) => {
    const user = await f.friend(options)
    expect(await status(user)).toEqual({ eligible: false, reason: 'profile', profileReady: false, areaReady: true })
  })

  it('asks for preferences when none are saved', async () => {
    expect(await status(await f.onboarded())).toEqual({ eligible: false, reason: 'preferences', profileReady: true, areaReady: false })
  })

  it('asks for preferences when they name no search area', async () => {
    const user = await f.friend()
    await h.db.update(friendsPreferences).set({ searchLocationId: null }).where(eq(friendsPreferences.userId, user.id))
    expect(await status(user)).toEqual({ eligible: false, reason: 'preferences', profileReady: true, areaReady: false })
  })

  it('asks for the location again when the search area has expired', async () => {
    const user = await f.onboarded()
    await expire((await f.inFriends(user)).id)
    expect(await status(user)).toEqual({ eligible: false, reason: 'location', profileReady: true, areaReady: false })
  })

  it('asks for the location again when an area from the device loses the location setting', async () => {
    const user = await f.onboarded()
    await f.saveSettings(user, { location: true })
    const area = await f.searchLocation(user, 'friends', { origin: 'device-assisted' })
    await h.db.insert(friendsPreferences).values({ userId: user.id, revision: 1, ageMin: 18, ageMax: 99, radiusMiles: 25, searchLocationId: area.id, setupStarted: true })
    expect(await status(user)).toMatchObject({ eligible: true })
    await f.saveSettings(user, { location: false })
    expect(await status(user)).toMatchObject({ eligible: false, reason: 'location', areaReady: false })
  })

  it('asks for preferences when everything is in place but Friends was never started', async () => {
    const user = await f.friend({ setupStarted: false })
    expect(await status(user)).toEqual({ eligible: false, reason: 'preferences', profileReady: true, areaReady: true })
  })

  it('names the first thing that is missing', async () => {
    const underage = await f.friend({ birthdate: turns(18, 1), photo: false })
    await f.saveSettings(underage, { discoverable: false })
    expect((await status(underage)).reason).toBe('age')

    const hidden = await f.friend({ photo: false, setupStarted: false })
    await f.saveSettings(hidden, { friendsDiscovery: false })
    expect((await status(hidden)).reason).toBe('discovery_off')

    const unfinished = await f.onboarded({ photo: false })
    expect((await status(unfinished)).reason).toBe('profile')

    const lapsed = await f.onboarded()
    await expire((await f.inFriends(lapsed, { setupStarted: false })).id)
    expect((await status(lapsed)).reason).toBe('location')
  })
})

describe('POST /api/friends/start', () => {
  it('needs a session', async () => {
    expect((await h.request('POST', '/api/friends/start')).status).toBe(401)
  })

  it('starts Friends for a user who has everything in place', async () => {
    const user = await f.friend({ setupStarted: false })
    const start = await h.request('POST', '/api/friends/start', { token: user.token })
    expect(start.status).toBe(200)
    expect(start.body).toEqual({ eligible: true, reason: null, profileReady: true, areaReady: true })
    expect(await started(user)).toBe(true)
    expect(await status(user)).toEqual(start.body)
  })

  it('changes nothing when Friends is already started, and leaves the preferences revision alone', async () => {
    const user = await f.friend()
    const again = await h.request('POST', '/api/friends/start', { token: user.token })
    expect(again.status).toBe(200)
    expect(again.body.eligible).toBe(true)
    expect((await h.request('GET', '/api/friends/preferences', { token: user.token })).body.revision).toBe(1)
  })

  it.each([
    ['has saved no preferences', async () => f.onboarded()],
    ['has no photo', async () => f.friend({ photo: false, setupStarted: false })],
    ['has no interest', async () => f.friend({ interests: [], setupStarted: false })],
    ['is 17', async () => f.friend({ birthdate: turns(18, 1), setupStarted: false })],
    ['is 100', async () => f.friend({ birthdate: turns(100), setupStarted: false })],
    ['switched off being discoverable', async () => {
      const user = await f.friend({ setupStarted: false })
      await f.saveSettings(user, { discoverable: false })
      return user
    }],
    ['switched off Friends discovery', async () => {
      const user = await f.friend({ setupStarted: false })
      await f.saveSettings(user, { friendsDiscovery: false })
      return user
    }],
    ['named no search area', async () => {
      const user = await f.friend({ setupStarted: false })
      await h.db.update(friendsPreferences).set({ searchLocationId: null }).where(eq(friendsPreferences.userId, user.id))
      return user
    }],
    ['has a search area that expired', async () => {
      const user = await f.onboarded()
      await expire((await f.inFriends(user, { setupStarted: false })).id)
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('refuses a user who %s and starts nothing', async (_name, make) => {
    const user = await make()
    const start = await h.request('POST', '/api/friends/start', { token: user.token })
    expect(start.status).toBe(409)
    expect(start.body.error.code).toBe('friends_setup_required')
    expect(await started(user) ?? false).toBe(false)
  })

  it('does not start another user', async () => {
    const [a, b] = [await f.friend({ setupStarted: false }), await f.friend({ setupStarted: false })]
    await h.request('POST', '/api/friends/start', { token: a.token })
    expect(await started(b)).toBe(false)
  })
})
