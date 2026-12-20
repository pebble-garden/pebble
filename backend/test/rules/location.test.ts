import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { datingProfiles } from '../../src/dating/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profiles } from '../../src/profile/schema.js'
import { hasSearchArea, searchArea } from '../../src/rules/location.js'
import { CAMPUS, createFixtures } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('a usable search area', () => {
  it('is the location the preferences of that mode point at', async () => {
    const user = await f.friend()
    expect(await searchArea(h.db, 'friends', user.id)).toMatchObject({ areaLabel: 'Stony Brook', origin: 'map-pin', location: CAMPUS, expiresAt: null })
  })

  it('is per mode', async () => {
    const user = await f.friend()
    expect(await searchArea(h.db, 'dating', user.id)).toBeNull()
    await f.inDating(user)
    expect(await searchArea(h.db, 'dating', user.id)).not.toBeNull()
  })

  it('is missing for a user who has chosen none', async () => {
    const user = await f.onboarded()
    await f.searchLocation(user, 'friends')
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
  })

  it('is missing once the location has expired, and present until then', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends', { expiresAt: new Date(Date.now() + 60_000) })
    await h.db.insert(friendsPreferences).values({ userId: user.id, ageMin: 18, ageMax: 99, radiusMiles: 10, searchLocationId: location.id })
    expect(await searchArea(h.db, 'friends', user.id)).not.toBeNull()
    await h.db.update(searchLocations).set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, location.id))
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
  })

  it('is missing once the location is deleted, which clears the preference', async () => {
    const user = await f.friend()
    await h.db.delete(searchLocations).where(eq(searchLocations.userId, user.id))
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
    const [preferences] = await h.db.select().from(friendsPreferences).where(eq(friendsPreferences.userId, user.id))
    expect(preferences).toMatchObject({ searchLocationId: null, setupStarted: true })
  })

  it('is never a location chosen for the other mode or by someone else', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    const forDating = await f.searchLocation(user, 'dating')
    await h.db.insert(friendsPreferences).values({ userId: user.id, ageMin: 18, ageMax: 99, radiusMiles: 10, searchLocationId: forDating.id })
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()

    const theirs = await f.searchLocation(other, 'dating')
    await f.inDating(user)
    await h.db.update(datingProfiles).set({ searchLocationId: theirs.id }).where(eq(datingProfiles.userId, user.id))
    expect(await searchArea(h.db, 'dating', user.id)).toBeNull()
  })

  it('needs the location setting on when it started from the device, and only then', async () => {
    const user = await f.onboarded()
    const location = await f.searchLocation(user, 'friends', { origin: 'device-assisted' })
    await h.db.insert(friendsPreferences).values({ userId: user.id, ageMin: 18, ageMax: 99, radiusMiles: 10, searchLocationId: location.id })
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
    await f.saveSettings(user, { location: true })
    expect(await searchArea(h.db, 'friends', user.id)).not.toBeNull()
    await f.saveSettings(user, { location: false })
    expect(await searchArea(h.db, 'friends', user.id)).toBeNull()
  })

  it('filters a listing', async () => {
    const [withArea, without] = [await f.friend(), await f.onboarded()]
    const rows = await h.db.select({ id: profiles.userId }).from(profiles).where(hasSearchArea('friends', profiles.userId))
    expect(rows.map(row => row.id)).toEqual([withArea.id])
    expect(rows.map(row => row.id)).not.toContain(without.id)
  })
})
