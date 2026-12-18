import { describe, expect, it } from 'vitest'
import type { GeocodedArea } from '../../src/locations/geocoder.js'
import { CAMPUS } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()

/** An area as the geocoder describes it: the hamlet of Stony Brook unless told otherwise. */
const area = (overrides: Partial<GeocodedArea> = {}): GeocodedArea => ({
  center: CAMPUS, countryCode: 'US', state: 'New York', county: 'Suffolk', city: 'Brookhaven', district: 'Stony Brook', neighbourhood: null, ...overrides,
})

const search = (token: string | undefined, body: unknown) => h.request('POST', '/api/locations/geocode', { token, body })
const name = (token: string | undefined, body: unknown) => h.request('POST', '/api/locations/reverse-geocode', { token, body })

describe('POST /api/locations/geocode', () => {
  it('needs a session', async () => {
    const response = await search(undefined, { query: 'stony brook' })
    expect(response.status).toBe(401)
    expect(response.body.error.code).toBe('unauthenticated')
    expect(h.geocoder.asked).toEqual([])
  })

  it('lists the places found, each with the name its area is saved under', async () => {
    const { token } = await h.user()
    h.geocoder.found = [area(), area({ center: { latitude: 40.6526, longitude: -73.9497 }, county: null, city: 'New York', district: 'Brooklyn' })]
    const response = await search(token, { query: 'brook' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ places: [
      { description: 'Stony Brook, Brookhaven, NY', areaLabel: 'Stony Brook, NY', center: CAMPUS },
      { description: 'Brooklyn, New York, NY', areaLabel: 'Brooklyn, NY', center: { latitude: 40.6526, longitude: -73.9497 } },
    ] })
  })

  it('tells the geocoder the text, the country and how many to find, and nothing else', async () => {
    const { token } = await h.user()
    await search(token, { query: '  stony brook  ' })
    expect(h.geocoder.asked).toEqual([{ search: 'stony brook', countryCode: 'US', limit: 10 }])
  })

  it('names an area after the smallest place known, then the state', async () => {
    const { token } = await h.user()
    h.geocoder.found = [
      area({ neighbourhood: 'Park Slope', district: 'Brooklyn', city: 'New York', county: null }),
      area({ district: null, city: 'Port Jefferson' }),
      area({ district: null, city: null, state: 'Wyoming', county: 'Washakie' }),
      area({ district: null, city: 'Washington', county: null, state: 'District of Columbia' }),
      area({ district: null, city: 'Springfield', county: null, state: 'Jefferson' }),
      area({ district: null, city: 'Lonely', county: null, state: null }),
    ]
    const response = await search(token, { query: 'anything' })
    expect(response.body.places.map((place: { description: string, areaLabel: string }) => [place.description, place.areaLabel])).toEqual([
      ['Park Slope, Brooklyn, NY', 'Park Slope, NY'],
      ['Port Jefferson, Suffolk, NY', 'Port Jefferson, NY'],
      ['Washakie, WY', 'Washakie, WY'],
      ['Washington, DC', 'Washington, DC'],
      ['Springfield, Jefferson', 'Springfield, Jefferson'],
      ['Lonely', 'Lonely'],
    ])
  })

  it('leaves out places outside the United States and places without a name', async () => {
    const { token } = await h.user()
    h.geocoder.found = [
      area({ countryCode: 'CA', state: 'Ontario', county: null, city: 'Toronto', district: null }),
      area({ countryCode: null }),
      area({ county: null, city: null, district: null }),
      area({ district: '\u0007' }),
      area({ district: null, city: 'Setauket' }),
    ]
    const response = await search(token, { query: 'anything' })
    expect(response.body.places.map((place: { areaLabel: string }) => place.areaLabel)).toEqual(['Setauket, NY'])
  })

  it('lists a place once when the geocoder knows it twice', async () => {
    const { token } = await h.user()
    h.geocoder.found = [
      area({ district: 'Brookhaven', city: 'Brookhaven', center: { latitude: 40.7792653, longitude: -72.9153827 } }),
      area({ district: null, city: 'Brookhaven', center: { latitude: 40.78, longitude: -72.92 } }),
      area({ district: null, city: 'Brookhaven', county: 'DeKalb', state: 'Georgia' }),
    ]
    const response = await search(token, { query: 'brookhaven' })
    expect(response.body.places).toEqual([
      { description: 'Brookhaven, Suffolk, NY', areaLabel: 'Brookhaven, NY', center: { latitude: 40.7792653, longitude: -72.9153827 } },
      { description: 'Brookhaven, DeKalb, GA', areaLabel: 'Brookhaven, GA', center: CAMPUS },
    ])
  })

  it('cuts a name that is too long to keep', async () => {
    const { token } = await h.user()
    h.geocoder.found = [area({ district: 'A'.repeat(130) })]
    const response = await search(token, { query: 'aaaa' })
    expect(response.body.places[0].areaLabel).toBe('A'.repeat(120))
  })

  it('finds nothing when the geocoder does', async () => {
    const { token } = await h.user()
    const response = await search(token, { query: 'zzzz' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ places: [] })
  })

  it.each([
    ['no text', {}],
    ['one letter', { query: ' a ' }],
    ['text that is too long', { query: 'a'.repeat(121) }],
    ['text that is not a string', { query: 42 }],
    ['an unknown field', { query: 'stony brook', near: CAMPUS }],
  ])('refuses %s', async (_what, body) => {
    const { token } = await h.user()
    const response = await search(token, body)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('invalid_request')
    expect(h.geocoder.asked).toEqual([])
  })

  it('answers 503 when the geocoder cannot be used', async () => {
    const { token } = await h.user()
    h.geocoder.down = true
    const response = await search(token, { query: 'stony brook' })
    expect(response.status).toBe(503)
    expect(response.body.error).toEqual({ code: 'geocoder_unavailable', message: 'Location search is unavailable. Try again.' })
  })
})

describe('POST /api/locations/reverse-geocode', () => {
  it('needs a session', async () => {
    const response = await name(undefined, { center: CAMPUS })
    expect(response.status).toBe(401)
    expect(h.geocoder.asked).toEqual([])
  })

  it('names the area at a position', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = area()
    const response = await name(token, { center: CAMPUS })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ areaLabel: 'Stony Brook, NY' })
  })

  it('tells the geocoder the position only to a hundredth of a degree, and nothing else', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = area()
    await name(token, { center: { latitude: 40.912345678, longitude: -73.123456789 } })
    await name(token, { center: { latitude: -33.8567844, longitude: 151.2152967 } })
    expect(h.geocoder.asked).toEqual([
      { locate: { latitude: 40.91, longitude: -73.12 } },
      { locate: { latitude: -33.86, longitude: 151.22 } },
    ])
  })

  it('refuses a position outside the United States', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = area({ countryCode: 'CA', state: 'Ontario', county: null, city: 'Toronto', district: null })
    const response = await name(token, { center: { latitude: 43.65, longitude: -79.38 } })
    expect(response.status).toBe(400)
    expect(response.body.error).toEqual({ code: 'outside_united_states', message: 'Choose an area in the United States.' })
  })

  it('refuses a position in no country', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = area({ countryCode: null })
    const response = await name(token, { center: CAMPUS })
    expect(response.body.error.code).toBe('outside_united_states')
  })

  it('refuses a position with nothing near it', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = null
    const response = await name(token, { center: { latitude: 38, longitude: -60 } })
    expect(response.status).toBe(400)
    expect(response.body.error).toEqual({ code: 'no_named_area', message: 'Choose a nearby city or neighborhood on the map.' })
  })

  it('refuses a position in the United States that no town, city or county claims', async () => {
    const { token } = await h.user()
    h.geocoder.nearest = area({ county: null, city: null, district: null })
    const response = await name(token, { center: CAMPUS })
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('no_named_area')
  })

  it.each([
    ['no position', {}],
    ['a latitude off the globe', { center: { latitude: 90.5, longitude: 0 } }],
    ['a longitude off the globe', { center: { latitude: 0, longitude: -180.5 } }],
    ['a position in words', { center: { latitude: '40.9', longitude: '-73.1' } }],
    ['a position with more in it', { center: { ...CAMPUS, accuracy: 5 } }],
    ['an unknown field', { center: CAMPUS, deviceAssisted: true }],
  ])('refuses %s', async (_what, body) => {
    const { token } = await h.user()
    const response = await name(token, body)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('invalid_request')
    expect(h.geocoder.asked).toEqual([])
  })

  it('answers 503 when the geocoder cannot be used', async () => {
    const { token } = await h.user()
    h.geocoder.down = true
    const response = await name(token, { center: CAMPUS })
    expect(response.status).toBe(503)
    expect(response.body.error.code).toBe('geocoder_unavailable')
  })
})

describe('the limit on lookups', () => {
  it('is 60 a minute for each user, counting both kinds together', async () => {
    const [user, other] = [await h.user(), await h.user()]
    h.geocoder.nearest = area()
    for (let count = 0; count < 30; count++) {
      expect((await search(user.token, { query: 'stony brook' })).status).toBe(200)
      expect((await name(user.token, { center: CAMPUS })).status).toBe(200)
    }
    for (const response of [await search(user.token, { query: 'stony brook' }), await name(user.token, { center: CAMPUS })]) {
      expect(response.status).toBe(429)
      expect(response.body.error.code).toBe('rate_limited')
      expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0)
    }
    expect(h.geocoder.asked).toHaveLength(60)
    expect((await search(other.token, { query: 'stony brook' })).status).toBe(200)
  })

  it('is counted before the request is read', async () => {
    const { token } = await h.user()
    for (let count = 0; count < 60; count++) await search(token, { query: '' })
    const response = await search(token, { query: '' })
    expect(response.status).toBe(429)
  })
})
