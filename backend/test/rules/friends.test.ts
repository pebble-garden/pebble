import { and, eq, ne } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profiles } from '../../src/profile/schema.js'
import { friendsPairAllowed, isFriendsEligible, isFriendsPairAllowed } from '../../src/rules/friends.js'
import { CAMPUS, createFixtures, milesNorth, turns } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('taking part in Friends', () => {
  it('needs admission, a ready profile, Friends started and a usable search area', async () => {
    expect(await isFriendsEligible(h.db, (await f.friend()).id)).toBe(true)
  })

  it('is refused to someone who has not started Friends', async () => {
    expect(await isFriendsEligible(h.db, (await f.onboarded()).id)).toBe(false)
    expect(await isFriendsEligible(h.db, (await f.friend({ setupStarted: false })).id)).toBe(false)
  })

  it('is refused without a ready profile', async () => {
    expect(await isFriendsEligible(h.db, (await f.friend({ photo: false })).id)).toBe(false)
    expect(await isFriendsEligible(h.db, (await f.friend({ interests: [] })).id)).toBe(false)
  })

  it('is refused without a usable search area', async () => {
    const user = await f.friend()
    await h.db.delete(searchLocations).where(eq(searchLocations.userId, user.id))
    expect(await isFriendsEligible(h.db, user.id)).toBe(false)
  })

  it('is refused to a minor, to someone of 100, to a banned user, and with either switch off', async () => {
    expect(await isFriendsEligible(h.db, (await f.friend({ birthdate: turns(18, 1) })).id)).toBe(false)
    expect(await isFriendsEligible(h.db, (await f.friend({ birthdate: turns(100) })).id)).toBe(false)
    expect(await isFriendsEligible(h.db, (await f.friend({ birthdate: turns(100, 1) })).id)).toBe(true)

    const banned = await f.friend()
    await f.ban(banned)
    expect(await isFriendsEligible(h.db, banned.id)).toBe(false)

    const hidden = await f.friend()
    await f.saveSettings(hidden, { discoverable: false })
    expect(await isFriendsEligible(h.db, hidden.id)).toBe(false)

    const friendsOff = await f.friend()
    await f.saveSettings(friendsOff, { friendsDiscovery: false })
    expect(await isFriendsEligible(h.db, friendsOff.id)).toBe(false)

    const datingOff = await f.friend()
    await f.saveSettings(datingOff, { datingDiscovery: false })
    expect(await isFriendsEligible(h.db, datingOff.id)).toBe(true)
  })
})

describe('a Friends pair', () => {
  it('is allowed between two people who take part, in each other\'s age range and reach', async () => {
    const [a, b] = [await f.friend(), await f.friend({ at: milesNorth(CAMPUS, 5) })]
    expect(await isFriendsPairAllowed(h.db, a.id, b.id)).toBe(true)
    expect(await isFriendsPairAllowed(h.db, b.id, a.id)).toBe(true)
  })

  it('is never a person with themselves', async () => {
    const a = await f.friend()
    expect(await isFriendsPairAllowed(h.db, a.id, a.id)).toBe(false)
  })

  it('is refused when either does not take part', async () => {
    const [a, outsider] = [await f.friend(), await f.onboarded()]
    expect(await isFriendsPairAllowed(h.db, a.id, outsider.id)).toBe(false)
    expect(await isFriendsPairAllowed(h.db, outsider.id, a.id)).toBe(false)
  })

  it('is refused when either has blocked the other', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    await f.block(b, a)
    expect(await isFriendsPairAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await isFriendsPairAllowed(h.db, b.id, a.id)).toBe(false)
  })

  it('is refused when either is outside the other\'s age range', async () => {
    const picky = await f.friend({ birthdate: turns(25), ageMin: 24, ageMax: 26 })
    const tooOld = await f.friend({ birthdate: turns(27) })
    const inRange = await f.friend({ birthdate: turns(26, -1) })
    const wantsOlder = await f.friend({ birthdate: turns(25), ageMin: 30, ageMax: 40 })
    expect(await isFriendsPairAllowed(h.db, picky.id, tooOld.id)).toBe(false)
    expect(await isFriendsPairAllowed(h.db, tooOld.id, picky.id)).toBe(false)
    expect(await isFriendsPairAllowed(h.db, picky.id, inRange.id)).toBe(true)
    expect(await isFriendsPairAllowed(h.db, picky.id, wantsOlder.id)).toBe(false)
  })

  it('is refused beyond the smaller of the two radii', async () => {
    const near = await f.friend({ radiusMiles: 50 })
    const tenAway = await f.friend({ at: milesNorth(CAMPUS, 10), radiusMiles: 9 })
    expect(await isFriendsPairAllowed(h.db, near.id, tenAway.id)).toBe(false)
    await h.db.update(friendsPreferences).set({ radiusMiles: 11 }).where(eq(friendsPreferences.userId, tenAway.id))
    expect(await isFriendsPairAllowed(h.db, near.id, tenAway.id)).toBe(true)
  })

  it('filters the people a viewer may be shown', async () => {
    const viewer = await f.friend()
    const [near, far, blocked, outsider] = [
      await f.friend({ at: milesNorth(CAMPUS, 3) }), await f.friend({ at: milesNorth(CAMPUS, 60) }), await f.friend(), await f.onboarded(),
    ]
    await f.block(viewer, blocked)
    const shown = await h.db.select({ id: profiles.userId }).from(profiles)
      .where(and(ne(profiles.userId, viewer.id), friendsPairAllowed(viewer.id, profiles.userId)))
    expect(shown.map(row => row.id)).toEqual([near.id])
    expect([far.id, blocked.id, outsider.id].some(id => shown.some(row => row.id === id))).toBe(false)
  })
})
