import type { Point } from '../db/columns.js'

/**
 * A place as a geocoder describes it: where it is, and the names of the areas it lies in, from
 * the neighbourhood up to the country. A level the geocoder has no name for is null. A place
 * that is itself an area carries its own name at its level.
 */
export interface GeocodedArea {
  center: Point
  neighbourhood: string | null
  /** A part of a city or town: a borough, a suburb, a hamlet. */
  district: string | null
  /** A city, town or village. */
  city: string | null
  county: string | null
  /** The state's full name. */
  state: string | null
  /** ISO 3166-1 alpha-2, in upper case. */
  countryCode: string | null
}

/**
 * The outside service that finds places by name and names the place at a position. Its methods
 * take the text or the position and nothing else, so nothing about the person asking can reach
 * it. Both throw `GeocoderError` when the service gives no usable answer.
 */
export interface Geocoder {
  /** Neighbourhoods, towns, cities and counties of one country whose name matches `text`, best first. */
  search(text: string, options: { countryCode: string, limit: number }): Promise<GeocodedArea[]>
  /** What is at `point` or nearest to it; null when nothing is near. */
  locate(point: Point): Promise<GeocodedArea | null>
}

/** The geocoder could not be reached, refused, or answered something that is not an answer. */
export class GeocoderError extends Error {}
