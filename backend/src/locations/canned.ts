import type { Point } from '../db/columns.js'
import { GeocoderError, type GeocodedArea, type Geocoder } from './geocoder.js'

type Asked = { search: string, countryCode: string, limit: number } | { locate: Point }

/**
 * A geocoder for tests. It answers with what a test put in `found` and `nearest`, fails every
 * lookup while `down` is set, and keeps what it was asked in `asked`.
 */
export function cannedGeocoder(): Geocoder & { found: GeocodedArea[], nearest: GeocodedArea | null, down: boolean, asked: Asked[], reset(): void } {
  const geocoder = {
    found: [] as GeocodedArea[],
    nearest: null as GeocodedArea | null,
    down: false,
    asked: [] as Asked[],
    reset() {
      geocoder.found = []
      geocoder.nearest = null
      geocoder.down = false
      geocoder.asked = []
    },
    async search(text: string, options: { countryCode: string, limit: number }) {
      geocoder.asked.push({ search: text, ...options })
      if (geocoder.down) throw new GeocoderError('The canned geocoder is down.')
      return geocoder.found.slice(0, options.limit)
    },
    async locate(point: Point) {
      geocoder.asked.push({ locate: point })
      if (geocoder.down) throw new GeocoderError('The canned geocoder is down.')
      return geocoder.nearest
    },
  }
  return geocoder
}
