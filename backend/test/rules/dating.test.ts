import { and, eq, ne } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { datingProfiles } from '../../src/dating/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profiles } from '../../src/profile/schema.js'
import { datingPairAllowed, datingTargetColumns, isDatingEligible, isDatingPairAllowed } from '../../src/rules/dating.js'
import { CAMPUS, createFixtures, milesNorth, turns } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('who a Dating profile wants to meet', () => {
  it('follows from gender and sexuality when they settle it', () => {
    expect(datingTargetColumns({ gender: 'Man', sexuality: 'Straight', clarifiedTargets: [] })).toEqual({ targetsAnyone: false, targetGenders: ['Woman'] })
    expect(datingTargetColumns({ gender: 'Woman', sexuality: 'Lesbian', clarifiedTargets: [] })).toEqual({ targetsAnyone: false, targetGenders: ['Woman'] })
    expect(datingTargetColumns({ gender: 'Man', sexuality: 'Pansexual', clarifiedTargets: ['Woman'] })).toEqual({ targetsAnyone: true, targetGenders: [] })
  })

  it('is what the owner said when they do not', () => {
    expect(datingTargetColumns({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman', 'Nonbinary'] })).toEqual({ targetsAnyone: false, targetGenders: ['Woman', 'Nonbinary'] })
  })

  it('is nobody until the owner has said enough', () => {
    expect(datingTargetColumns({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: [] })).toEqual({ targetsAnyone: false, targetGenders: [] })
    expect(datingTargetColumns({ gender: '', sexuality: 'Straight', clarifiedTargets: ['Woman'] })).toEqual({ targetsAnyone: false, targetGenders: [] })
  })
})

describe('being eligible for Dating', () => {
  it('needs admission, a ready profile, complete details, a saved search and a usable search area', async () => {
    expect(await isDatingEligible(h.db, (await f.dater()).id)).toBe(true)
    expect(await isDatingEligible(h.db, (await f.dater({ enabled: false })).id)).toBe(true)
  })

  it('is refused to someone with no Dating profile', async () => {
    expect(await isDatingEligible(h.db, (await f.friend()).id)).toBe(false)
  })

  it('is refused while the details are incomplete or settle nobody to meet', async () => {
    const noStyle = await f.dater()
    await h.db.update(datingProfiles).set({ style: '', enabled: false }).where(eq(datingProfiles.userId, noStyle.id))
    expect(await isDatingEligible(h.db, noStyle.id)).toBe(false)
    expect(await isDatingEligible(h.db, (await f.dater({ gender: 'Nonbinary', sexuality: 'Queer' })).id)).toBe(false)
    expect(await isDatingEligible(h.db, (await f.dater({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Man'] })).id)).toBe(true)
  })

  it('is refused without a saved search or a usable search area', async () => {
    const noSearch = await f.dater()
    await h.db.update(datingProfiles).set({ ageMin: null, ageMax: null, radiusMiles: null, searchLocationId: null }).where(eq(datingProfiles.userId, noSearch.id))
    expect(await isDatingEligible(h.db, noSearch.id)).toBe(false)

    const noArea = await f.dater()
    await h.db.delete(searchLocations).where(eq(searchLocations.userId, noArea.id))
    expect(await isDatingEligible(h.db, noArea.id)).toBe(false)
  })

  it('is refused to a minor, to a banned user, and with discoverable or Dating discovery off', async () => {
    expect(await isDatingEligible(h.db, (await f.dater({ birthdate: turns(18, 1) })).id)).toBe(false)
    expect(await isDatingEligible(h.db, (await f.dater({ photo: false })).id)).toBe(false)

    const banned = await f.dater()
    await f.ban(banned)
    expect(await isDatingEligible(h.db, banned.id)).toBe(false)

    const hidden = await f.dater()
    await f.saveSettings(hidden, { discoverable: false })
    expect(await isDatingEligible(h.db, hidden.id)).toBe(false)

    const datingOff = await f.dater()
    await f.saveSettings(datingOff, { datingDiscovery: false })
    expect(await isDatingEligible(h.db, datingOff.id)).toBe(false)

    const friendsOff = await f.dater()
    await f.saveSettings(friendsOff, { friendsDiscovery: false })
    expect(await isDatingEligible(h.db, friendsOff.id)).toBe(true)
  })
})

describe('a Dating pair', () => {
  it('is allowed between two enabled, eligible people who want to meet each other', async () => {
    const [man, woman] = [await f.dater({ gender: 'Man', sexuality: 'Straight' }), await f.dater({ gender: 'Woman', sexuality: 'Straight', at: milesNorth(CAMPUS, 4) })]
    expect(await isDatingPairAllowed(h.db, man.id, woman.id)).toBe(true)
    expect(await isDatingPairAllowed(h.db, woman.id, man.id)).toBe(true)
  })

  it('is never a person with themselves', async () => {
    const a = await f.dater()
    expect(await isDatingPairAllowed(h.db, a.id, a.id)).toBe(false)
  })

  it('is refused unless each wants to meet the other\'s gender', async () => {
    const straightMan = await f.dater({ gender: 'Man', sexuality: 'Straight' })
    const gayMan = await f.dater({ gender: 'Man', sexuality: 'Gay' })
    const biWoman = await f.dater({ gender: 'Woman', sexuality: 'Bisexual' })
    const lesbian = await f.dater({ gender: 'Woman', sexuality: 'Lesbian' })
    const clarified = await f.dater({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman'] })
    expect(await isDatingPairAllowed(h.db, straightMan.id, gayMan.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, straightMan.id, lesbian.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, straightMan.id, biWoman.id)).toBe(true)
    expect(await isDatingPairAllowed(h.db, lesbian.id, biWoman.id)).toBe(true)
    expect(await isDatingPairAllowed(h.db, clarified.id, biWoman.id)).toBe(true)
    expect(await isDatingPairAllowed(h.db, clarified.id, lesbian.id)).toBe(false)
  })

  it('is refused unless both are enabled', async () => {
    const [a, b] = [await f.dater(), await f.dater({ enabled: false })]
    expect(await isDatingPairAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, b.id, a.id)).toBe(false)
  })

  it('is refused when either has blocked the other', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    await f.block(a, b)
    expect(await isDatingPairAllowed(h.db, a.id, b.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, b.id, a.id)).toBe(false)
  })

  it('is refused outside either age range or beyond the smaller radius', async () => {
    const picky = await f.dater({ birthdate: turns(30), ageMin: 28, ageMax: 32 })
    const young = await f.dater({ birthdate: turns(22) })
    const peer = await f.dater({ birthdate: turns(29) })
    expect(await isDatingPairAllowed(h.db, picky.id, young.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, young.id, picky.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, picky.id, peer.id)).toBe(true)

    const far = await f.dater({ at: milesNorth(CAMPUS, 20), radiusMiles: 100 })
    const homebody = await f.dater({ radiusMiles: 5 })
    expect(await isDatingPairAllowed(h.db, far.id, homebody.id)).toBe(false)
    expect(await isDatingPairAllowed(h.db, far.id, young.id)).toBe(true)
  })

  it('filters the people a viewer may be shown', async () => {
    const viewer = await f.dater({ gender: 'Woman', sexuality: 'Straight' })
    const [match, sameGender, disabled, friendOnly] = [
      await f.dater({ gender: 'Man', sexuality: 'Straight' }), await f.dater({ gender: 'Woman', sexuality: 'Straight' }),
      await f.dater({ gender: 'Man', sexuality: 'Straight', enabled: false }), await f.friend(),
    ]
    const shown = await h.db.select({ id: profiles.userId }).from(profiles)
      .where(and(ne(profiles.userId, viewer.id), datingPairAllowed(viewer.id, profiles.userId)))
    expect(shown.map(row => row.id)).toEqual([match.id])
    expect([sameGender.id, disabled.id, friendOnly.id].some(id => shown.some(row => row.id === id))).toBe(false)
  })
})
