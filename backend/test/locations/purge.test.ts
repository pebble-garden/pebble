import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { datingProfiles } from '../../src/dating/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { locationsJobs } from '../../src/locations/jobs.js'
import { searchLocations } from '../../src/locations/schema.js'
import { claimLocation, purgeLocations } from '../../src/locations/service.js'
import { searchArea } from '../../src/rules/location.js'
import { CAMPUS, createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const HOUR = 60 * 60 * 1000
const ids = async () => (await h.db.select({ id: searchLocations.id }).from(searchLocations)).map(row => row.id)

/** Moves the moment an area was chosen into the past, and with it an expiry if one is given. */
async function age(locationId: string, hours: number, expiresAt?: Date) {
  await h.db.update(searchLocations).set({ createdAt: new Date(Date.now() - hours * HOUR), ...(expiresAt ? { expiresAt } : {}) }).where(eq(searchLocations.id, locationId))
}

const pointFriendsAt = (user: TestUser, locationId: string) =>
  h.db.insert(friendsPreferences).values({ userId: user.id, revision: 1, ageMin: 18, ageMax: 99, radiusMiles: 10, searchLocationId: locationId })

describe('the purge of search areas', () => {
  it('deletes an area that has expired, and leaves the preferences that used it without one', async () => {
    const user = await f.onboarded()
    const friends = await f.inFriends(user)
    const dating = await f.inDating(user)
    await age(friends.id, 48, new Date(Date.now() - 1000))
    await age(dating.id, 48, new Date(Date.now() - 1000))

    expect(await purgeLocations(h.db)).toBe(2)
    expect(await ids()).toEqual([])
    const [preferences] = await h.db.select().from(friendsPreferences).where(eq(friendsPreferences.userId, user.id))
    expect(preferences).toMatchObject({ searchLocationId: null, setupStarted: true, radiusMiles: 25 })
    const [profile] = await h.db.select().from(datingProfiles).where(eq(datingProfiles.userId, user.id))
    expect(profile).toMatchObject({ searchLocationId: null, enabled: true, radiusMiles: 25 })
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
  })

  it('keeps an area until the moment it expires', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends', { expiresAt: new Date(Date.now() + 60_000) })
    await pointFriendsAt(user, location.id)
    expect(await purgeLocations(h.db)).toBe(0)
    expect(await ids()).toEqual([location.id])
  })

  it('deletes an area chosen more than a day ago that no preferences point at', async () => {
    const user = await f.onboarded()
    const [old, recent] = [await f.searchLocation(user, 'friends'), await f.searchLocation(user, 'dating')]
    await age(old.id, 25)
    await age(recent.id, 23)
    expect(await purgeLocations(h.db)).toBe(1)
    expect(await ids()).toEqual([recent.id])
  })

  it('keeps an area that Friends or Dating preferences point at, however old', async () => {
    const user = await f.onboarded()
    const friends = await f.inFriends(user)
    const dating = await f.inDating(user)
    await age(friends.id, 24 * 400)
    await age(dating.id, 24 * 400)
    expect(await purgeLocations(h.db)).toBe(0)
    expect((await ids()).sort()).toEqual([friends.id, dating.id].sort())
  })

  it('deletes the area a user moved away from, a day after it was chosen', async () => {
    const user = await f.onboarded()
    const first = await f.inFriends(user)
    const second = await f.searchLocation(user, 'friends')
    await h.db.update(friendsPreferences).set({ searchLocationId: second.id }).where(eq(friendsPreferences.userId, user.id))
    await age(first.id, 25)
    await age(second.id, 25)
    expect(await purgeLocations(h.db)).toBe(1)
    expect(await ids()).toEqual([second.id])
  })

  it('leaves alone an area that a save in progress has claimed, and keeps it once that save points at it', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends')
    await age(location.id, 25)
    await h.db.transaction(async tx => {
      expect(await claimLocation(tx, user.id, 'friends', location.id)).toMatchObject({ id: location.id })
      expect(await purgeLocations(h.db)).toBe(0)
      await tx.insert(friendsPreferences).values({ userId: user.id, revision: 1, ageMin: 18, ageMax: 99, radiusMiles: 10, searchLocationId: location.id })
    })
    expect(await purgeLocations(h.db)).toBe(0)
    expect(await ids()).toEqual([location.id])
  })

  it('makes a save that comes while it deletes an area find the area gone', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends')
    await age(location.id, 25)
    let claimed: Promise<unknown> | undefined
    await h.db.transaction(async purge => {
      await purge.delete(searchLocations).where(eq(searchLocations.id, location.id))
      // The claim waits for the row until this transaction ends.
      claimed = h.db.transaction(tx => claimLocation(tx, user.id, 'friends', location.id))
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    expect(await claimed).toBeNull()
  })
})

describe('the purge job', () => {
  it('runs every fifteen minutes', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends')
    await age(location.id, 25)
    const job = locationsJobs(h.deps).scheduled?.find(scheduled => scheduled.name === 'locations-purge')
    expect(job?.cron).toBe('*/15 * * * *')
    await job!.run()
    expect(await ids()).toEqual([])
  })
})

describe('claiming an area for a save', () => {
  const claim = (user: TestUser, mode: 'friends' | 'dating', locationId: string) => h.db.transaction(tx => claimLocation(tx, user.id, mode, locationId))

  it('gives the user\'s usable area for the mode', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'dating', { origin: 'place-search' })
    expect(await claim(user, 'dating', location.id)).toEqual({ id: location.id, areaLabel: 'Stony Brook', origin: 'place-search', location: CAMPUS, expiresAt: null })
  })

  it('gives nothing for an area of the other mode, of another user, or that does not exist', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    const mine = await f.searchLocation(user, 'friends')
    const theirs = await f.searchLocation(other, 'dating')
    expect(await claim(user, 'dating', mine.id)).toBeNull()
    expect(await claim(user, 'dating', theirs.id)).toBeNull()
    expect(await claim(user, 'friends', crypto.randomUUID())).toBeNull()
  })

  it('gives nothing for an area that has expired', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends', { expiresAt: new Date(Date.now() + 60_000) })
    expect(await claim(user, 'friends', location.id)).not.toBeNull()
    await age(location.id, 2, new Date(Date.now() - 1000))
    expect(await claim(user, 'friends', location.id)).toBeNull()
  })

  it('gives an area that started from the device only while the location setting is on', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends', { origin: 'device-assisted' })
    expect(await claim(user, 'friends', location.id)).toBeNull()
    await f.saveSettings(user, { location: true })
    expect(await claim(user, 'friends', location.id)).not.toBeNull()
  })
})
