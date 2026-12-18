import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GeocoderError } from '../../src/locations/geocoder.js'
import { photonGeocoder } from '../../src/locations/photon.js'
import { testEnv } from '../harness.js'

// The files in `photon/` are answers recorded from https://photon.komoot.io on 2026-12-17 to the
// requests this implementation makes: the place searches for "stony brook" and "brookhaven", and
// the lookups of the points their names describe.
const recorded = (name: string) => readFileSync(new URL(`./photon/${name}.json`, import.meta.url), 'utf8')

const NOTHING = JSON.stringify({ type: 'FeatureCollection', features: [] })

/** A Photon that answers every request with `body` and keeps the requests it got. */
function photon(body: string, status = 200) {
  const requests: { url: URL, init: RequestInit }[] = []
  const geocoder = photonGeocoder({
    url: 'https://photon.test',
    userAgent: 'Pebble (https://app.test)',
    fetch: async (input, init = {}) => {
      requests.push({ url: new URL(String(input)), init })
      return new Response(body, { status })
    },
  })
  return { geocoder, requests }
}

const US = { countryCode: 'US', limit: 10 }

describe('the PHOTON_URL setting', () => {
  it('names the public Photon server when it is unset or empty, and any other server it is given', () => {
    expect(testEnv().PHOTON_URL).toBe('https://photon.komoot.io')
    expect(testEnv({ PHOTON_URL: '' }).PHOTON_URL).toBe('https://photon.komoot.io')
    expect(testEnv({ PHOTON_URL: 'http://photon.internal:2322' }).PHOTON_URL).toBe('http://photon.internal:2322')
  })

  it('stops the server from starting on a value that is not a URL', () => {
    expect(() => testEnv({ PHOTON_URL: 'photon' })).toThrow(/PHOTON_URL/)
  })
})

describe('searching Photon for places', () => {
  it('sends the text, the country and the kinds of place wanted, and nothing about who asks', async () => {
    const { geocoder, requests } = photon(NOTHING)
    await geocoder.search('stony brook', US)
    expect(requests).toHaveLength(1)
    const { url, init } = requests[0]!
    expect(url.origin + url.pathname).toBe('https://photon.test/api')
    expect([...url.searchParams]).toEqual([
      ['q', 'stony brook'], ['limit', '10'], ['lang', 'en'], ['countrycode', 'US'],
      ['layer', 'locality'], ['layer', 'district'], ['layer', 'city'], ['layer', 'county'], ['osm_tag', 'place'],
    ])
    expect(init.method ?? 'GET').toBe('GET')
    expect(init.body).toBeUndefined()
    expect([...new Headers(init.headers)]).toEqual([['accept', 'application/json'], ['user-agent', 'Pebble (https://app.test)']])
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('reads each place as the area it is, inside the areas around it', async () => {
    const { geocoder } = photon(recorded('search-stony-brook'))
    expect(await geocoder.search('stony brook', US)).toEqual([
      { center: { latitude: 40.9256538, longitude: -73.140943 }, countryCode: 'US', state: 'New York', county: 'Suffolk', city: 'Brookhaven', district: 'Stony Brook', neighbourhood: null },
      { center: { latitude: 40.9098832, longitude: -73.1215495 }, countryCode: 'US', state: 'New York', county: 'Suffolk', city: 'Brookhaven', district: 'Stony Brook', neighbourhood: 'Stony Brook University' },
      { center: { latitude: 40.1834421, longitude: -75.1062832 }, countryCode: 'US', state: 'Pennsylvania', county: 'Montgomery', city: 'Hatboro', district: 'Stony Brook', neighbourhood: null },
      { center: { latitude: 42.8347208, longitude: -83.7899655 }, countryCode: 'US', state: 'Michigan', county: 'Genesee', city: null, district: null, neighbourhood: 'Stony Brook' },
    ])
  })

  it('reads towns and villages as cities', async () => {
    const { geocoder } = photon(recorded('search-brookhaven'))
    const places = await geocoder.search('brookhaven', US)
    expect(places).toHaveLength(10)
    expect(places[0]).toEqual({ center: { latitude: 31.5790667, longitude: -90.4407122 }, countryCode: 'US', state: 'Mississippi', county: 'Lincoln', city: 'Brookhaven', district: null, neighbourhood: null })
    expect(places[1]).toMatchObject({ state: 'New York', county: 'Suffolk', city: 'Brookhaven', district: 'Brookhaven' })
  })

  it('finds nothing when Photon does', async () => {
    const { geocoder } = photon(NOTHING)
    expect(await geocoder.search('zzzzqqqqxxxx', US)).toEqual([])
  })

  it('leaves out what is not an area, has no name or has no position it can read', async () => {
    const feature = (properties: object, coordinates: unknown = [-73.1, 40.9]) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } })
    const { geocoder } = photon(JSON.stringify({ features: [
      feature({ type: 'house', name: 'Stony Brook University', city: 'Brookhaven', countrycode: 'US' }),
      feature({ type: 'city', countrycode: 'US' }),
      feature({ type: 'city', name: 'Nowhere', countrycode: 'US' }, [-73.1]),
      feature({ type: 'city', name: 'Off The Map', countrycode: 'US' }, [-73.1, 95]),
      'not a feature',
      feature({ type: 'city', name: 'Port Jefferson', state: 'New York', countrycode: 'us' }),
    ] }))
    expect(await geocoder.search('port', US)).toEqual([
      { center: { latitude: 40.9, longitude: -73.1 }, countryCode: 'US', state: 'New York', county: null, city: 'Port Jefferson', district: null, neighbourhood: null },
    ])
  })
})

describe('asking Photon what is at a point', () => {
  it('sends the point and nothing about who asks', async () => {
    const { geocoder, requests } = photon(NOTHING)
    await geocoder.locate({ latitude: 40.91, longitude: -73.12 })
    expect(requests).toHaveLength(1)
    const { url, init } = requests[0]!
    expect(url.origin + url.pathname).toBe('https://photon.test/reverse')
    expect([...url.searchParams]).toEqual([['lat', '40.91'], ['lon', '-73.12'], ['lang', 'en'], ['limit', '1'], ['radius', '10']])
    expect(init.body).toBeUndefined()
    expect([...new Headers(init.headers)]).toEqual([['accept', 'application/json'], ['user-agent', 'Pebble (https://app.test)']])
  })

  it('reads the areas around a street', async () => {
    const { geocoder } = photon(recorded('reverse-campus'))
    expect(await geocoder.locate({ latitude: 40.91, longitude: -73.12 })).toEqual(
      { center: { latitude: 40.9096998, longitude: -73.1202366 }, countryCode: 'US', state: 'New York', county: 'Suffolk', city: 'Brookhaven', district: 'Stony Brook', neighbourhood: null })
  })

  it('reads the neighbourhood of a building in a city', async () => {
    const { geocoder } = photon(recorded('reverse-park-slope'))
    expect(await geocoder.locate({ latitude: 40.67, longitude: -73.98 })).toMatchObject(
      { countryCode: 'US', state: 'New York', county: null, city: 'New York', district: 'Brooklyn', neighbourhood: 'Park Slope' })
  })

  it('reads a place far from any town, which has only a county', async () => {
    const { geocoder } = photon(recorded('reverse-wyoming'))
    expect(await geocoder.locate({ latitude: 44, longitude: -107.5 })).toMatchObject(
      { countryCode: 'US', state: 'Wyoming', county: 'Washakie', city: null, district: null, neighbourhood: null })
  })

  it('reads the country of a place abroad', async () => {
    const { geocoder } = photon(recorded('reverse-toronto'))
    expect(await geocoder.locate({ latitude: 43.65, longitude: -79.38 })).toMatchObject({ countryCode: 'CA', state: 'Ontario', city: 'Toronto' })
  })

  it('finds nothing in the open sea', async () => {
    const { geocoder } = photon(recorded('reverse-ocean'))
    expect(await geocoder.locate({ latitude: 38, longitude: -60 })).toBeNull()
  })
})

describe('a Photon that cannot be used', () => {
  it.each([429, 500, 503])('fails when Photon answers %i', async status => {
    const { geocoder } = photon(NOTHING, status)
    await expect(geocoder.search('stony brook', US)).rejects.toBeInstanceOf(GeocoderError)
    await expect(geocoder.locate({ latitude: 40.91, longitude: -73.12 })).rejects.toBeInstanceOf(GeocoderError)
  })

  it.each(['<html>busy</html>', '{"message":"ok"}', '[]', 'null'])('fails when Photon answers %s', async body => {
    const { geocoder } = photon(body)
    await expect(geocoder.search('stony brook', US)).rejects.toBeInstanceOf(GeocoderError)
  })

  it('fails when Photon cannot be reached, without repeating what was asked', async () => {
    const geocoder = photonGeocoder({ url: 'https://photon.test', userAgent: 'Pebble', fetch: async input => { throw new TypeError(`fetch failed: ${String(input)}`) } })
    const failure = await geocoder.search('my secret street', US).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GeocoderError)
    expect((failure as Error).message).not.toContain('secret')
  })

  it('gives up on a Photon that does not answer in time', async () => {
    const geocoder = photonGeocoder({
      url: 'https://photon.test', userAgent: 'Pebble', timeoutMs: 20,
      fetch: (_input, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))),
    })
    await expect(geocoder.locate({ latitude: 40.91, longitude: -73.12 })).rejects.toBeInstanceOf(GeocoderError)
  })

  it('calls a Photon that is served under a path', async () => {
    const requests: string[] = []
    const geocoder = photonGeocoder({ url: 'https://maps.test/photon/', userAgent: 'Pebble', fetch: async input => { requests.push(String(input)); return new Response(NOTHING) } })
    await geocoder.search('stony brook', US)
    await geocoder.locate({ latitude: 40.91, longitude: -73.12 })
    expect(requests.map(url => new URL(url).pathname)).toEqual(['/photon/api', '/photon/reverse'])
  })
})
