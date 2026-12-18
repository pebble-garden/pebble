import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { profiles } from '../../src/profile/schema.js'
import { ageOf, isAdult, isAdultBirthdate } from '../../src/rules/age.js'
import { createFixtures, turns } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('the 18+ rule for a stored birthdate', () => {
  it('admits someone on their 18th birthday and anyone older', async () => {
    expect(await isAdult(h.db, (await f.onboarded({ birthdate: turns(18) })).id)).toBe(true)
    expect(await isAdult(h.db, (await f.onboarded({ birthdate: turns(40, -3) })).id)).toBe(true)
  })

  it('refuses someone who turns 18 tomorrow', async () => {
    expect(await isAdult(h.db, (await f.onboarded({ birthdate: turns(18, 1) })).id)).toBe(false)
  })

  it('refuses a user with no profile, and one whose profile has no birthdate', async () => {
    expect(await isAdult(h.db, (await h.user()).id)).toBe(false)
    const user = await f.onboarded()
    await h.db.update(profiles).set({ birthdate: null }).where(eq(profiles.userId, user.id))
    expect(await isAdult(h.db, user.id)).toBe(false)
  })

  it('counts age in whole years in a listing', async () => {
    const [young, old] = [await f.onboarded({ birthdate: turns(19, 1) }), await f.onboarded({ birthdate: turns(30) })]
    const rows = await h.db.select({ userId: profiles.userId, age: ageOf(profiles.birthdate) }).from(profiles)
    expect(Object.fromEntries(rows.map(row => [row.userId, row.age]))).toEqual({ [young.id]: 18, [old.id]: 30 })
  })
})

describe('the 18+ rule for a birthdate that is not stored yet', () => {
  const noon = new Date('2026-06-15T16:00:00Z')

  it('admits from the 18th birthday on', () => {
    expect(isAdultBirthdate('2008-06-15', noon)).toBe(true)
    expect(isAdultBirthdate('1990-01-01', noon)).toBe(true)
  })

  it('refuses the day before the 18th birthday, a date in the future and a date that does not exist', () => {
    expect(isAdultBirthdate('2008-06-16', noon)).toBe(false)
    expect(isAdultBirthdate('2030-01-01', noon)).toBe(false)
    expect(isAdultBirthdate('2001-02-30', noon)).toBe(false)
    expect(isAdultBirthdate('not a date', noon)).toBe(false)
  })

  it('goes by the date on campus, not the date in UTC', () => {
    // 03:30 UTC on the 15th is still the evening of the 14th in New York.
    expect(isAdultBirthdate('2008-06-15', new Date('2026-06-15T03:30:00Z'))).toBe(false)
    expect(isAdultBirthdate('2008-06-15', new Date('2026-06-15T04:00:00Z'))).toBe(true)
  })

  it('gives someone born on 29 February their birthday on 1 March in a year without one', () => {
    expect(isAdultBirthdate('2008-02-29', new Date('2026-02-28T17:00:00Z'))).toBe(false)
    expect(isAdultBirthdate('2008-02-29', new Date('2026-03-01T17:00:00Z'))).toBe(true)
  })

  it('agrees with the stored form on the boundary', async () => {
    for (const birthdate of [turns(18), turns(18, 1), turns(18, -1)]) {
      const user = await f.onboarded({ birthdate })
      expect(await isAdult(h.db, user.id)).toBe(isAdultBirthdate(birthdate))
    }
  })
})
