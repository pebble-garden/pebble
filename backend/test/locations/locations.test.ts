import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { searchLocations } from '../../src/locations/schema.js'
import { CAMPUS, createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

/** The choice of an area on the map, as the picker sends it. */
const choice = (overrides: Record<string, unknown> = {}) => ({
  requestId: crypto.randomUUID(), mode: 'friends', origin: 'map-pin', center: CAMPUS, areaLabel: 'Stony Brook, NY', ...overrides,
})

const create = (token: string | undefined, body: unknown) => h.request('POST', '/api/locations', { token, body })
const read = (token: string | undefined, id: string) => h.request('GET', `/api/locations/${id}`, { token })
const rowsOf = (user: TestUser) => h.db.select().from(searchLocations).where(eq(searchLocations.userId, user.id))

/** Areas the user chose some minutes ago, written directly. */
async function chose(user: TestUser, count: number, minutesAgo: number, mode = 'friends') {
  await h.db.insert(searchLocations).values(Array.from({ length: count }, () => ({
    userId: user.id, mode, origin: 'map-pin', areaLabel: 'Stony Brook, NY', location: CAMPUS, requestId: crypto.randomUUID(),
    createdAt: new Date(Date.now() - minutesAgo * 60_000),
  })))
}

describe('POST /api/locations', () => {
  it('needs a session', async () => {
    const response = await create(undefined, choice())
    expect(response.status).toBe(401)
    expect(response.body.error.code).toBe('unauthenticated')
  })

  it('keeps the area exactly where it was chosen, without an expiry', async () => {
    const user = await h.user()
    const center = { latitude: 40.912345678901, longitude: -73.123456789012 }
    const body = choice({ center, mode: 'dating', origin: 'place-search' })
    const response = await create(user.token, body)
    expect(response.status).toBe(201)
    expect(response.body).toEqual({ id: expect.any(String), mode: 'dating', origin: 'place-search', areaLabel: 'Stony Brook, NY', center, expiresAt: null, usable: true })
    const rows = await rowsOf(user)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: response.body.id, userId: user.id, mode: 'dating', origin: 'place-search', areaLabel: 'Stony Brook, NY', location: center, requestId: body.requestId, expiresAt: null })
  })

  it('asks the geocoder nothing', async () => {
    const user = await h.user()
    await create(user.token, choice())
    expect(h.geocoder.asked).toEqual([])
  })

  it('answers a repeated request with the area it made the first time', async () => {
    const user = await h.user()
    const body = choice()
    const first = await create(user.token, body)
    const again = await create(user.token, { ...body, requestId: body.requestId.toUpperCase() })
    expect(again.status).toBe(201)
    expect(again.body).toEqual(first.body)
    expect(await rowsOf(user)).toHaveLength(1)
  })

  it.each([
    ['another mode', { mode: 'dating' }],
    ['another origin', { origin: 'place-search' }],
    ['another name', { areaLabel: 'Setauket, NY' }],
    ['another position', { center: { latitude: CAMPUS.latitude, longitude: CAMPUS.longitude + 0.0000001 } }],
  ])('refuses a request id used again for %s', async (_what, change) => {
    const user = await h.user()
    const body = choice()
    await create(user.token, body)
    const response = await create(user.token, { ...body, ...change })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('request_conflict')
    expect(await rowsOf(user)).toHaveLength(1)
  })

  it('keeps one user\'s request ids apart from another\'s', async () => {
    const [user, other] = [await h.user(), await h.user()]
    const body = choice()
    const mine = await create(user.token, body)
    const theirs = await create(other.token, { ...body, areaLabel: 'Setauket, NY' })
    expect(theirs.status).toBe(201)
    expect(theirs.body.id).not.toBe(mine.body.id)
    expect(theirs.body.areaLabel).toBe('Setauket, NY')
  })

  it('makes one area of the same request sent twice at once', async () => {
    const user = await h.user()
    const body = choice()
    const [first, second] = await Promise.all([create(user.token, body), create(user.token, body)])
    expect([first.status, second.status]).toEqual([201, 201])
    expect(second.body.id).toBe(first.body.id)
    expect(await rowsOf(user)).toHaveLength(1)
  })

  it.each([
    ['no request id', { requestId: undefined }],
    ['a request id that is not a uuid', { requestId: 'first' }],
    ['a mode there is none of', { mode: 'events' }],
    ['an origin there is none of', { origin: 'geocoded-area' }],
    ['a latitude off the globe', { center: { latitude: 91, longitude: 0 } }],
    ['a longitude off the globe', { center: { latitude: 0, longitude: 181 } }],
    ['a position with more in it', { center: { ...CAMPUS, accuracyMeters: 12 } }],
    ['no name', { areaLabel: undefined }],
    ['an empty name', { areaLabel: '' }],
    ['a blank name', { areaLabel: '   ' }],
    ['a name without a letter or a digit', { areaLabel: '—, …' }],
    ['a name with a control character', { areaLabel: 'Stony\u0000Brook' }],
    ['a name that is too long', { areaLabel: 'a'.repeat(121) }],
    ['an unknown field', { expiresAt: '2030-01-01T00:00:00.000Z' }],
  ])('refuses %s', async (_what, change) => {
    const user = await h.user()
    const response = await create(user.token, choice(change))
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('invalid_request')
    expect(await rowsOf(user)).toHaveLength(0)
  })

  it('accepts a name of 120 characters in any script', async () => {
    const user = await h.user()
    const areaLabel = `${'é'.repeat(116)}, 東京`
    const response = await create(user.token, choice({ areaLabel }))
    expect(response.status).toBe(201)
    expect(response.body.areaLabel).toBe(areaLabel)
  })
})

describe('an area that starts from the device\'s position', () => {
  it('is refused while the location setting is off', async () => {
    const user = await h.user()
    const response = await create(user.token, choice({ origin: 'device-assisted' }))
    expect(response.status).toBe(403)
    expect(response.body.error).toEqual({ code: 'location_setting_off', message: 'Enable location access in Profile → Discovery before using your current location.' })
    expect(await rowsOf(user)).toHaveLength(0)

    await f.saveSettings(user, { location: false })
    expect((await create(user.token, choice({ origin: 'device-assisted' }))).status).toBe(403)
  })

  it('is kept while the setting is on, and stops being usable when it is switched off', async () => {
    const user = await h.user()
    await f.saveSettings(user, { location: true })
    const response = await create(user.token, choice({ origin: 'device-assisted' }))
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({ origin: 'device-assisted', center: CAMPUS, usable: true })

    await f.saveSettings(user, { location: false })
    expect((await read(user.token, response.body.id)).body).toMatchObject({ id: response.body.id, usable: false })
    await f.saveSettings(user, { location: true })
    expect((await read(user.token, response.body.id)).body.usable).toBe(true)
  })

  it('is still the answer to its own request after the setting is switched off', async () => {
    const user = await h.user()
    await f.saveSettings(user, { location: true })
    const body = choice({ origin: 'device-assisted' })
    const first = await create(user.token, body)
    await f.saveSettings(user, { location: false })
    const again = await create(user.token, body)
    expect(again.status).toBe(201)
    expect(again.body).toEqual({ ...first.body, usable: false })
  })

  it('does not need the setting when the user placed the pin or searched instead', async () => {
    const user = await h.user()
    expect((await create(user.token, choice({ origin: 'map-pin' }))).status).toBe(201)
    expect((await create(user.token, choice({ origin: 'place-search' }))).status).toBe(201)
  })
})

describe('the limit on new areas', () => {
  it('is ten in an hour', async () => {
    const user = await h.user()
    await chose(user, 9, 20)
    expect((await create(user.token, choice())).status).toBe(201)
    const response = await create(user.token, choice())
    expect(response.status).toBe(429)
    expect(response.body.error).toMatchObject({ code: 'location_limit', message: 'Location lookup limit reached. Try again later.' })
    // The nine chosen twenty minutes ago leave the hour before the one chosen just now.
    const retryAfter = Number(response.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(40 * 60 - 10)
    expect(retryAfter).toBeLessThanOrEqual(40 * 60)
    expect(response.body.error.details).toEqual({ retryAfterSeconds: retryAfter })
    expect(await rowsOf(user)).toHaveLength(10)
  })

  it('counts Friends and Dating together', async () => {
    const user = await h.user()
    await chose(user, 5, 5, 'friends')
    await chose(user, 5, 5, 'dating')
    expect((await create(user.token, choice({ mode: 'friends' }))).status).toBe(429)
    expect((await create(user.token, choice({ mode: 'dating' }))).status).toBe(429)
  })

  it('forgets an area an hour after it was chosen', async () => {
    const user = await h.user()
    await chose(user, 10, 61)
    expect((await create(user.token, choice())).status).toBe(201)
  })

  it('is fifty in 24 hours', async () => {
    const user = await h.user()
    await chose(user, 49, 120)
    expect((await create(user.token, choice())).status).toBe(201)
    const response = await create(user.token, choice())
    expect(response.status).toBe(429)
    expect(response.body.error.code).toBe('location_limit')
    const retryAfter = Number(response.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(22 * 3600 - 10)
    expect(retryAfter).toBeLessThanOrEqual(22 * 3600)
  })

  it('forgets an area 24 hours after it was chosen', async () => {
    const user = await h.user()
    await chose(user, 50, 24 * 60 + 1)
    expect((await create(user.token, choice())).status).toBe(201)
  })

  it('is each user\'s own', async () => {
    const [user, other] = [await h.user(), await h.user()]
    await chose(user, 10, 5)
    expect((await create(other.token, choice())).status).toBe(201)
  })

  it('does not stop a repeated request from getting its answer', async () => {
    const user = await h.user()
    await chose(user, 9, 5)
    const body = choice()
    const first = await create(user.token, body)
    expect((await create(user.token, choice())).status).toBe(429)
    const again = await create(user.token, body)
    expect(again.status).toBe(201)
    expect(again.body).toEqual(first.body)
  })

  it('is reached before the location setting is looked at', async () => {
    const user = await h.user()
    await chose(user, 10, 5)
    const response = await create(user.token, choice({ origin: 'device-assisted' }))
    expect(response.status).toBe(429)
    expect(response.body.error.code).toBe('location_limit')
  })

  it('lets one of two requests through when one place is left', async () => {
    const user = await h.user()
    await chose(user, 9, 5)
    const responses = await Promise.all([create(user.token, choice()), create(user.token, choice())])
    expect(responses.map(response => response.status).sort()).toEqual([201, 429])
    expect(await rowsOf(user)).toHaveLength(10)
  })

  it('gives way to the limit on requests when they come too fast', async () => {
    const user = await h.user()
    for (let count = 0; count < 30; count++) await create(user.token, {})
    const response = await create(user.token, choice())
    expect(response.status).toBe(429)
    expect(response.body.error.code).toBe('rate_limited')
  })
})

describe('GET /api/locations/:locationId', () => {
  it('needs a session', async () => {
    const user = await h.user()
    const location = await f.searchLocation(user, 'friends')
    expect((await read(undefined, location.id)).status).toBe(401)
  })

  it('shows an area to the user who chose it, with its position', async () => {
    const user = await h.user()
    const location = await f.searchLocation(user, 'dating', { at: { latitude: 40.75, longitude: -73.99 }, origin: 'place-search' })
    const response = await read(user.token, location.id.toUpperCase())
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ id: location.id, mode: 'dating', origin: 'place-search', areaLabel: 'Stony Brook', center: { latitude: 40.75, longitude: -73.99 }, expiresAt: null, usable: true })
  })

  it('answers 404 for someone else\'s area, exactly as for one that does not exist', async () => {
    const [user, other] = [await h.user(), await h.user()]
    const theirs = await f.searchLocation(other, 'friends')
    const hidden = await read(user.token, theirs.id)
    const missing = await read(user.token, crypto.randomUUID())
    expect(hidden.status).toBe(404)
    expect(hidden.body).toEqual(missing.body)
    expect(hidden.body.error.code).toBe('not_found')
  })

  it('refuses an id that is not a uuid', async () => {
    const user = await h.user()
    const response = await read(user.token, 'friends')
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('invalid_request')
  })

  it('shows when an area expires, and that it is unusable once it has', async () => {
    const user = await h.user()
    const expiresAt = new Date(Date.now() + 60_000)
    const location = await f.searchLocation(user, 'friends', { expiresAt })
    expect((await read(user.token, location.id)).body).toMatchObject({ expiresAt: expiresAt.toISOString(), usable: true })

    await h.db.update(searchLocations).set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, location.id))
    expect((await read(user.token, location.id)).body).toMatchObject({ id: location.id, usable: false })
  })

  it('does not depend on preferences pointing at the area', async () => {
    const user = await f.friend()
    const [inUse] = await rowsOf(user)
    const spare = await f.searchLocation(user, 'friends')
    expect((await read(user.token, inUse!.id)).body.usable).toBe(true)
    expect((await read(user.token, spare.id)).body.usable).toBe(true)
  })
})
