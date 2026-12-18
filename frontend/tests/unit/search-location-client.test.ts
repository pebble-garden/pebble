import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { searchLocationClient } from '../../src/features/matchmaking/search-location-client'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals() })

const center = { latitude: 40.9126, longitude: -73.1234 }
const location = {
  id: '3f0e7c7e-52f4-4f0c-9d55-0d6b3f6f7a11', mode: 'friends', origin: 'map-pin', areaLabel: 'Stony Brook, NY',
  center, expiresAt: null, usable: true,
}
const sent = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body === undefined ? undefined : JSON.parse(request.body), request.headers, request.credentials])
const json = { 'Content-Type': 'application/json' }

it('looks places up by the text alone, in the body', async () => {
  const places = [{ description: 'Stony Brook, Suffolk, NY', areaLabel: 'Stony Brook, NY', center }]
  fetchMock.mockResolvedValue(Response.json({ places }))
  await expect(searchLocationClient.geocode('stony brook')).resolves.toEqual({ places })
  expect(sent()).toEqual([['POST', '/api/locations/geocode', { query: 'stony brook' }, json, 'same-origin']])
})

it('asks for the name of the area at a position', async () => {
  fetchMock.mockResolvedValue(Response.json({ areaLabel: 'Stony Brook, NY' }))
  await expect(searchLocationClient.reverseGeocode(center)).resolves.toEqual({ areaLabel: 'Stony Brook, NY' })
  expect(sent()).toEqual([['POST', '/api/locations/reverse-geocode', { center }, json, 'same-origin']])
})

it('records a chosen area and reads one back', async () => {
  const choice = { requestId: '8a1f6f0a-8f0b-4c58-9a44-6f1f9f3f2b10', mode: 'friends' as const, origin: 'map-pin' as const, center, areaLabel: 'Stony Brook, NY' }
  fetchMock.mockImplementation(async () => Response.json(location, { status: 201 }))
  await expect(searchLocationClient.create(choice)).resolves.toEqual(location)
  await expect(searchLocationClient.get(location.id)).resolves.toEqual(location)
  expect(sent()).toEqual([
    ['POST', '/api/locations', choice, json, 'same-origin'],
    ['GET', `/api/locations/${location.id}`, undefined, {}, 'same-origin'],
  ])
})

it('passes the caller\'s signal on, so a lookup the user moved on from is cancelled', async () => {
  const controller = new AbortController()
  fetchMock.mockResolvedValue(Response.json({ places: [] }))
  await searchLocationClient.geocode('stony brook', controller.signal)
  expect(fetchMock.mock.calls[0]![1].signal).toBe(controller.signal)
})

it('fails with the API\'s code and words for a place it will not name', async () => {
  fetchMock.mockResolvedValue(Response.json({ error: { code: 'outside_united_states', message: 'Choose an area in the United States.' } }, { status: 400 }))
  await expect(searchLocationClient.reverseGeocode({ latitude: 43.65, longitude: -79.38 })).rejects.toMatchObject({ status: 400, code: 'outside_united_states', message: 'Choose an area in the United States.' })
})

it('carries the wait of a reached limit', async () => {
  fetchMock.mockResolvedValue(Response.json({ error: { code: 'location_limit', message: 'Location lookup limit reached. Try again later.', details: { retryAfterSeconds: 1800 } } }, { status: 429, headers: { 'Retry-After': '1800' } }))
  const choice = { requestId: '8a1f6f0a-8f0b-4c58-9a44-6f1f9f3f2b10', mode: 'dating' as const, origin: 'place-search' as const, center, areaLabel: 'Stony Brook, NY' }
  await expect(searchLocationClient.create(choice)).rejects.toMatchObject({ status: 429, code: 'location_limit', retryAfterSeconds: 1800 })
})

it('refuses an answer that is not a search area', async () => {
  fetchMock.mockResolvedValue(Response.json({ ...location, center: { latitude: 140, longitude: 0 } }))
  await expect(searchLocationClient.get(location.id)).rejects.toMatchObject({ code: 'invalid_response' })
})
