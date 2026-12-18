import { z } from 'zod'
import type { Point } from '../db/columns.js'
import { GeocoderError, type GeocodedArea, type Geocoder } from './geocoder.js'

// Photon (https://github.com/komoot/photon) geocodes OpenStreetMap data. It answers both lookups
// with a GeoJSON list of features. A feature's `type` says what kind of thing it is, `name` is its
// own name, and `locality`, `district`, `city`, `county` and `state` name the areas around it.

const TIMEOUT_MS = 8000

// How far from a position Photon looks for the nearest place, in kilometres. Its own default of
// one finds nothing in open country.
const NEAR_KM = 10

const Feature = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)], z.number()) }),
  properties: z.object({
    type: z.string().optional(),
    name: z.string().optional(),
    locality: z.string().optional(),
    district: z.string().optional(),
    city: z.string().optional(),
    county: z.string().optional(),
    state: z.string().optional(),
    countrycode: z.string().optional(),
  }),
})
type Feature = z.infer<typeof Feature>

const Answer = z.object({ features: z.array(z.unknown()) })

// The kinds of feature that are areas, and the level each one's own name belongs at.
const AREA_LEVELS = { locality: 'neighbourhood', district: 'district', city: 'city', county: 'county' } as const
type AreaType = keyof typeof AREA_LEVELS

const isArea = (feature: Feature): feature is Feature & { properties: { type: AreaType, name: string } } =>
  feature.properties.name !== undefined && feature.properties.type !== undefined && feature.properties.type in AREA_LEVELS

function toArea({ geometry, properties }: Feature): GeocodedArea {
  const [longitude, latitude] = geometry.coordinates
  return {
    center: { latitude, longitude },
    neighbourhood: properties.locality ?? null,
    district: properties.district ?? null,
    city: properties.city ?? null,
    county: properties.county ?? null,
    state: properties.state ?? null,
    countryCode: properties.countrycode?.toUpperCase() ?? null,
  }
}

/**
 * A Photon server at `url`, such as `https://photon.komoot.io`. Each request carries the search
 * text or the position, and `userAgent` to say which application is calling.
 */
export function photonGeocoder(options: { url: string, userAgent: string, timeoutMs?: number, fetch?: typeof fetch }): Geocoder {
  const request = options.fetch ?? fetch
  const base = options.url.replace(/\/+$/, '')

  /** The features Photon answers with. A feature in a shape this does not know is left out. */
  async function features(path: string, parameters: [string, string][]) {
    let response: Response
    try {
      response = await request(`${base}${path}?${new URLSearchParams(parameters)}`, {
        headers: { Accept: 'application/json', 'User-Agent': options.userAgent },
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      })
    } catch (error) {
      // The cause may quote the address that was asked for, so it is not passed on.
      throw new GeocoderError(`Photon did not answer (${error instanceof Error ? error.name : 'unknown error'}).`)
    }
    if (!response.ok) throw new GeocoderError(`Photon answered ${response.status}.`)
    const answer = Answer.safeParse(await response.json().catch(() => undefined))
    if (!answer.success) throw new GeocoderError('Photon answered something that is not a list of features.')
    return answer.data.features.flatMap(item => {
      const feature = Feature.safeParse(item)
      return feature.success ? [feature.data] : []
    })
  }

  return {
    async search(text, { countryCode, limit }) {
      const found = await features('/api', [
        ['q', text], ['limit', String(limit)], ['lang', 'en'], ['countrycode', countryCode],
        ...Object.keys(AREA_LEVELS).map((layer): [string, string] => ['layer', layer]),
        // Of everything at those levels, only what OpenStreetMap tags as a place: not a housing
        // estate or a retail park.
        ['osm_tag', 'place'],
      ])
      return found.filter(isArea).map(feature => ({ ...toArea(feature), [AREA_LEVELS[feature.properties.type]]: feature.properties.name }))
    },
    async locate(point: Point) {
      const [nearest] = await features('/reverse', [
        ['lat', String(point.latitude)], ['lon', String(point.longitude)], ['lang', 'en'], ['limit', '1'], ['radius', String(NEAR_KM)],
      ])
      return nearest ? toArea(nearest) : null
    },
  }
}
