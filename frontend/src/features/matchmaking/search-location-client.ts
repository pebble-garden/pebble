import {
  GeocodeResponseSchema,
  ReverseGeocodeResponseSchema,
  SearchLocationSchema,
  type CreateSearchLocation,
  type Point,
} from '../../../../shared/search-locations'
import { authorizedRequest } from '../../auth/authorizedRequest'

/**
 * The area picker's calls to `/api/locations`. Each rejects with an `ApiRequestError` whose
 * message can be shown. The route's own codes:
 *
 * - `geocode`, `reverseGeocode`: 503 `geocoder_unavailable`.
 * - `reverseGeocode`: 400 `outside_united_states`, 400 `no_named_area`.
 * - `create`: 429 `location_limit` (too many new areas lately), 403 `location_setting_off` (an
 *   area that started from the device's position while the location setting is off), 409
 *   `request_conflict`.
 */
export const searchLocationClient = {
  /** The places in the United States that match what the user typed, best first. */
  geocode: (query: string, signal?: AbortSignal) =>
    authorizedRequest('/api/locations/geocode', GeocodeResponseSchema, { body: { query }, signal }),
  /** The name of the area at a position. */
  reverseGeocode: (center: Point, signal?: AbortSignal) =>
    authorizedRequest('/api/locations/reverse-geocode', ReverseGeocodeResponseSchema, { body: { center }, signal }),
  /** Records a chosen area. The same choice sent again returns the area made the first time. */
  create: (choice: CreateSearchLocation, signal?: AbortSignal) =>
    authorizedRequest('/api/locations', SearchLocationSchema, { body: choice, signal }),
  /** One of the user's own areas; 404 `not_found` for any other. */
  get: (id: string, signal?: AbortSignal) =>
    authorizedRequest(`/api/locations/${encodeURIComponent(id)}`, SearchLocationSchema, { signal }),
}
