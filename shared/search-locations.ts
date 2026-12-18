import { z } from 'zod'
import { RequestIdSchema, TimestampSchema, UuidSchema } from './api.js'
import { FriendsLabelSchema } from './friends-search-preferences.js'

// The contract of `/api/locations`: the area a user searches around in Friends or in Dating, and
// the lookups the area picker uses to name one.

/** The modes that search around an area. A user has one area for each. */
export const SearchModeSchema = z.enum(['friends', 'dating'])

/** How the user picked an area: found by name, placed on the map, or started from the device's position. */
export const LocationOriginSchema = z.enum(['place-search', 'map-pin', 'device-assisted'])

/** A position in degrees. */
export const PointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
}).strict()

/**
 * The name of an area, such as `Stony Brook, NY`: up to 120 characters, none of them a control
 * character, at least one a letter or a digit. Only the user who chose the area ever sees it.
 */
export const AreaLabelSchema = z.string().max(120).regex(/^[^\p{Cc}\p{Cs}]*[\p{L}\p{N}][^\p{Cc}\p{Cs}]*$/u)

/** What the user typed to find a place. */
export const GeocodeRequestSchema = z.object({ query: z.string().trim().min(2).max(120) }).strict()

/**
 * A place found by name. `description` tells it apart from others of the same name in the list of
 * results; `areaLabel` is the name its area is saved under.
 */
export const GeocodedPlaceSchema = z.object({ description: z.string(), areaLabel: AreaLabelSchema, center: PointSchema })

export const MAX_GEOCODED_PLACES = 10

export const GeocodeResponseSchema = z.object({ places: z.array(GeocodedPlaceSchema).max(MAX_GEOCODED_PLACES) })

/** The position on the map whose area is to be named. */
export const ReverseGeocodeRequestSchema = z.object({ center: PointSchema }).strict()

export const ReverseGeocodeResponseSchema = z.object({ areaLabel: AreaLabelSchema })

/**
 * The choice of a search area. `center` is kept exactly as sent, and `areaLabel` is the name a
 * lookup gave it.
 */
export const CreateSearchLocationSchema = z.object({
  requestId: RequestIdSchema,
  mode: SearchModeSchema,
  origin: LocationOriginSchema,
  center: PointSchema,
  areaLabel: AreaLabelSchema,
}).strict()

/**
 * A search area as its owner sees it. `expiresAt` is null when it does not expire. `usable` tells
 * whether Friends or Dating would search around it right now: false once it has expired, and for
 * an area that started from the device's position while the location setting is off.
 */
export const SearchLocationSchema = z.object({
  id: UuidSchema,
  mode: SearchModeSchema,
  origin: LocationOriginSchema,
  areaLabel: z.string(),
  center: PointSchema,
  expiresAt: TimestampSchema.nullable(),
  usable: z.boolean(),
})

export type SearchMode = z.infer<typeof SearchModeSchema>
export type LocationOrigin = z.infer<typeof LocationOriginSchema>
export type Point = z.infer<typeof PointSchema>
export type GeocodedPlace = z.infer<typeof GeocodedPlaceSchema>
export type CreateSearchLocation = z.infer<typeof CreateSearchLocationSchema>
export type SearchLocation = z.infer<typeof SearchLocationSchema>

const id = z.uuid().transform(value => value.toLowerCase())
export const SearchLocationReceiptSchema = z.object({ id, mode: SearchModeSchema, source: z.enum(['home', 'temporary']), areaLabel: FriendsLabelSchema,
  method: z.enum(['geocoded-area', 'device-reported', 'selected-area']), expiresAt: z.iso.datetime({ offset: true }), usable: z.boolean() }).strict()
export type SearchLocationReceipt = z.infer<typeof SearchLocationReceiptSchema>
