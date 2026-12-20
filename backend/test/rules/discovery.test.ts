import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { datingProfiles } from '../../src/dating/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { photos } from '../../src/photos/schema.js'
import { profileInterests, profiles } from '../../src/profile/schema.js'
import { discoverable, isDiscoverable, isDiscoveryAllowed, isOnboarded, isProfileReady } from '../../src/rules/discovery.js'
import { createFixtures, turns } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('onboarded', () => {
  it('is a user with a profile that has a birthdate', async () => {
    expect(await isOnboarded(h.db, (await f.onboarded()).id)).toBe(true)
  })

  it('is not a user without a profile, nor one whose profile has no birthdate', async () => {
    expect(await isOnboarded(h.db, (await h.user()).id)).toBe(false)
    const user = await f.onboarded()
    await h.db.update(profiles).set({ birthdate: null }).where(eq(profiles.userId, user.id))
    expect(await isOnboarded(h.db, user.id)).toBe(false)
  })
})

describe('admission to discovery', () => {
  it('takes an adult with a profile who has saved no settings', async () => {
    expect(await isDiscoveryAllowed(h.db, (await f.onboarded()).id)).toBe(true)
  })

  it('refuses a minor', async () => {
    expect(await isDiscoveryAllowed(h.db, (await f.onboarded({ birthdate: turns(18, 1) })).id)).toBe(false)
  })

  it('refuses a user without a profile', async () => {
    expect(await isDiscoveryAllowed(h.db, (await h.user()).id)).toBe(false)
  })

  it('refuses a banned user until the ban is over', async () => {
    const user = await f.onboarded()
    await f.ban(user)
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(false)
    await f.ban(user, new Date(Date.now() - 1000))
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(true)
  })

  it('refuses a user who switched discoverable off, and takes them back when it is on again', async () => {
    const user = await f.onboarded()
    await f.saveSettings(user, { discoverable: false })
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(false)
    await f.saveSettings(user, { discoverable: true })
    expect(await isDiscoveryAllowed(h.db, user.id)).toBe(true)
  })
})

describe('a ready profile', () => {
  it('has at least one interest and one photo', async () => {
    expect(await isProfileReady(h.db, (await f.onboarded()).id)).toBe(true)
  })

  it('is not ready without an interest or without a photo', async () => {
    expect(await isProfileReady(h.db, (await f.onboarded({ interests: [] })).id)).toBe(false)
    expect(await isProfileReady(h.db, (await f.onboarded({ photo: false })).id)).toBe(false)
  })
})

describe('discoverable', () => {
  it('is someone admitted and ready who started Friends or enabled Dating', async () => {
    expect(await isDiscoverable(h.db, (await f.friend()).id)).toBe(true)
    expect(await isDiscoverable(h.db, (await f.dater()).id)).toBe(true)
  })

  it('is not someone who only finished onboarding', async () => {
    expect(await isDiscoverable(h.db, (await f.onboarded()).id)).toBe(false)
  })

  it('is not someone who saved Friends preferences without starting, or Dating details without enabling', async () => {
    expect(await isDiscoverable(h.db, (await f.friend({ setupStarted: false })).id)).toBe(false)
    expect(await isDiscoverable(h.db, (await f.dater({ enabled: false })).id)).toBe(false)
  })

  it('follows the switch of the mode the user takes part in', async () => {
    const friend = await f.friend()
    await f.saveSettings(friend, { friendsDiscovery: false })
    expect(await isDiscoverable(h.db, friend.id)).toBe(false)

    const both = await f.friend()
    await f.inDating(both)
    await f.saveSettings(both, { friendsDiscovery: false })
    expect(await isDiscoverable(h.db, both.id)).toBe(true)
    await f.saveSettings(both, { datingDiscovery: false })
    expect(await isDiscoverable(h.db, both.id)).toBe(false)
  })

  it('stops with the profile no longer ready, a ban, or discoverable switched off', async () => {
    const noPhoto = await f.friend()
    await h.db.delete(photos).where(eq(photos.userId, noPhoto.id))
    expect(await isDiscoverable(h.db, noPhoto.id)).toBe(false)

    const noInterest = await f.friend()
    await h.db.delete(profileInterests).where(eq(profileInterests.userId, noInterest.id))
    expect(await isDiscoverable(h.db, noInterest.id)).toBe(false)

    const banned = await f.dater()
    await f.ban(banned)
    expect(await isDiscoverable(h.db, banned.id)).toBe(false)

    const hidden = await f.dater()
    await f.saveSettings(hidden, { discoverable: false })
    expect(await isDiscoverable(h.db, hidden.id)).toBe(false)
  })

  it('filters a listing, also one over the tables the rule itself reads', async () => {
    const [friend, dater, plain] = [await f.friend(), await f.dater(), await f.onboarded()]
    const people = await h.db.select({ id: profiles.userId }).from(profiles).where(discoverable(profiles.userId))
    expect(people.map(row => row.id).sort()).toEqual([friend.id, dater.id].sort())
    expect(people.map(row => row.id)).not.toContain(plain.id)

    const started = await h.db.select({ id: friendsPreferences.userId }).from(friendsPreferences).where(discoverable(friendsPreferences.userId))
    expect(started.map(row => row.id)).toEqual([friend.id])
    const enabled = await h.db.select({ id: datingProfiles.userId }).from(datingProfiles).where(discoverable(datingProfiles.userId))
    expect(enabled.map(row => row.id)).toEqual([dater.id])
  })
})
