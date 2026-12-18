import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { searchLocations } from '../../src/locations/schema.js'
import { distanceMiles, milesBetween, pointValue, withinMiles } from '../../src/rules/distance.js'
import { holds } from '../../src/rules/sql.js'
import { CAMPUS, createFixtures, milesNorth } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('distance', () => {
  it('is measured along the spheroid, in miles', async () => {
    // One degree of longitude on the equator is 111.319 km; one of latitude from it is 110.574 km.
    expect(await distanceMiles(h.db, { latitude: 0, longitude: 0 }, { latitude: 0, longitude: 1 })).toBeCloseTo(69.171, 2)
    expect(await distanceMiles(h.db, { latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 })).toBeCloseTo(68.708, 2)
    expect(await distanceMiles(h.db, CAMPUS, CAMPUS)).toBe(0)
  })

  it('is the same in both directions', async () => {
    const far = milesNorth(CAMPUS, 12)
    expect(await distanceMiles(h.db, CAMPUS, far)).toBeCloseTo(await distanceMiles(h.db, far, CAMPUS), 9)
    expect(await distanceMiles(h.db, CAMPUS, far)).toBeCloseTo(12, 1)
  })

  it('tells within from beyond a radius', async () => {
    const tenMilesAway = pointValue(milesNorth(CAMPUS, 10))
    expect(await holds(h.db, withinMiles(pointValue(CAMPUS), tenMilesAway, 10.2))).toBe(true)
    expect(await holds(h.db, withinMiles(pointValue(CAMPUS), tenMilesAway, 9.8))).toBe(false)
  })

  it('works on stored points, which come back as they went in', async () => {
    const user = await f.onboarded()
    const at = { latitude: 40.123456, longitude: -73.654321 }
    const location = await f.searchLocation(user, 'friends', { at })
    expect(location.location).toEqual(at)
    const [row] = await h.db.select({ location: searchLocations.location, miles: sql<number>`${milesBetween(searchLocations.location, pointValue(CAMPUS))}::float8` })
      .from(searchLocations).where(eq(searchLocations.id, location.id))
    expect(row!.location).toEqual(at)
    expect(row!.miles).toBeCloseTo(await distanceMiles(h.db, at, CAMPUS), 6)
  })
})
