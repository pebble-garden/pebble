import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { AreaLabelSchema, MAX_GEOCODED_PLACES, type CreateSearchLocation, type GeocodedPlace } from '../../../shared/search-locations.js'
import type { Deps } from '../context.js'
import { datingProfiles } from '../dating/schema.js'
import type { Point } from '../db/columns.js'
import type { Db, Queryable, Tx } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { friendsPreferences } from '../friends/schema.js'
import { ApiError, badRequest, forbidden, notFound, unavailable } from '../http/errors.js'
import { requestConflict } from '../http/idempotency.js'
import { locationSettingOn, usableLocation, type DiscoveryMode } from '../rules/location.js'
import { holds } from '../rules/sql.js'
import { GeocoderError, type GeocodedArea, type Geocoder } from './geocoder.js'
import { searchLocations } from './schema.js'
import { US_STATE_CODES } from './us-states.js'

// A search area is a point the user chose and the name of the neighbourhood or town around it.
// The point is kept exactly as chosen and is shown to nobody but its owner; other people only
// ever learn a distance, which `rules/distance.ts` computes. The name comes from the geocoder,
// which is asked about a text or about a coarse position and never about a person.

/** Search areas are offered in this country only. */
const COUNTRY = 'US'

const LABEL_LENGTH = 120

/** New areas one user may choose, in Friends and Dating together, within each number of hours. */
const QUOTA = [{ max: 10, hours: 1 }, { max: 50, hours: 24 }]

/** An area nobody's preferences point at is deleted this long after it was chosen. */
const UNUSED_HOURS = 24

const PURGE_BATCH = 1000

// --- Naming areas ---------------------------------------------------------------------------

/** The names of an area from the smallest place the geocoder knows it by to the largest. */
const namesOf = (area: GeocodedArea) => [area.neighbourhood, area.district, area.city, area.county].filter(name => name !== null)

const stateOf = (area: GeocodedArea) => (area.state === null ? null : US_STATE_CODES[area.state] ?? area.state)

/** `Park Slope, NY`: the smallest place and the state. Null for an area without a usable name. */
function labelOf(area: GeocodedArea) {
  const [name] = namesOf(area)
  if (name === undefined) return null
  const label = [...[name, stateOf(area)].filter(part => part !== null).join(', ')].slice(0, LABEL_LENGTH).join('')
  return AreaLabelSchema.safeParse(label).success ? label : null
}

/** `Park Slope, Brooklyn, NY`: the label with the next larger place in it, to tell namesakes apart. */
function describe(area: GeocodedArea) {
  const [name, ...larger] = namesOf(area)
  return [name, larger.find(other => other !== name), stateOf(area)].filter(part => part != null).join(', ')
}

// The geocoder learns where a pin is only to a hundredth of a degree, a cell about a kilometre
// across: enough to name the neighbourhood, too little to place a person.
const coarse = (point: Point): Point => ({ latitude: Number(point.latitude.toFixed(2)), longitude: Number(point.longitude.toFixed(2)) })

async function ask<T>(lookup: () => Promise<T>) {
  try {
    return await lookup()
  } catch (error) {
    if (!(error instanceof GeocoderError)) throw error
    console.error(`[locations] ${error.message}`)
    throw unavailable('geocoder_unavailable', 'Location search is unavailable. Try again.')
  }
}

/** The places in the United States that match what the user typed, best first, each one once. */
export async function findPlaces(geocoder: Geocoder, query: string): Promise<GeocodedPlace[]> {
  const areas = await ask(() => geocoder.search(query, { countryCode: COUNTRY, limit: MAX_GEOCODED_PLACES }))
  const places = new Map<string, GeocodedPlace>()
  for (const area of areas) {
    const areaLabel = area.countryCode === COUNTRY ? labelOf(area) : null
    const description = describe(area)
    if (areaLabel !== null && !places.has(description)) places.set(description, { description, areaLabel, center: area.center })
  }
  return [...places.values()].slice(0, MAX_GEOCODED_PLACES)
}

/**
 * The name of the area at a position. Refused with 400 `outside_united_states` for a position in
 * another country or in none, and with 400 `no_named_area` where no neighbourhood, town or
 * county is near.
 */
export async function nameArea(geocoder: Geocoder, center: Point) {
  const area = await ask(() => geocoder.locate(coarse(center)))
  if (area && area.countryCode !== COUNTRY) throw badRequest('outside_united_states', 'Choose an area in the United States.')
  const areaLabel = area && labelOf(area)
  if (!areaLabel) throw badRequest('no_named_area', 'Choose a nearby city or neighborhood on the map.')
  return areaLabel
}

// --- Search areas ---------------------------------------------------------------------------

/** One of the user's own areas, with whether Friends or Dating would search around it right now. */
async function findLocation(db: Queryable, userId: string, locationId: string) {
  const [location] = await db.select({
    id: searchLocations.id,
    mode: searchLocations.mode,
    origin: searchLocations.origin,
    areaLabel: searchLocations.areaLabel,
    center: searchLocations.location,
    expiresAt: searchLocations.expiresAt,
    usable: sql<boolean>`(${usableLocation('friends', userId)} or ${usableLocation('dating', userId)})`,
  }).from(searchLocations).where(and(eq(searchLocations.id, locationId), eq(searchLocations.userId, userId)))
  return location
}

/** The user's own area. Someone else's answers 404 `not_found`, like one that does not exist. */
export async function getLocation(db: Queryable, userId: string, locationId: string) {
  const location = await findLocation(db, userId, locationId)
  if (!location) throw notFound()
  return location
}

/** Seconds until the user may choose another area; 0 when they may now. */
async function quotaWait(db: Queryable, userId: string) {
  let seconds = 0
  for (const { max, hours } of QUOTA) {
    const window = sql`make_interval(hours => ${hours})`
    // The newest `max` areas in the window fill it; a place opens when the oldest of them leaves.
    const [filling] = await db.select({ leavesIn: sql<number>`ceil(extract(epoch from ${searchLocations.createdAt} + ${window} - now()))::int` })
      .from(searchLocations)
      .where(and(eq(searchLocations.userId, userId), gt(searchLocations.createdAt, sql`now() - ${window}`)))
      .orderBy(desc(searchLocations.createdAt)).offset(max - 1).limit(1)
    if (filling) seconds = Math.max(seconds, filling.leavesIn, 1)
  }
  return seconds
}

const sameChoice = (row: typeof searchLocations.$inferSelect, input: CreateSearchLocation) =>
  row.mode === input.mode && row.origin === input.origin && row.areaLabel === input.areaLabel
  && row.location.latitude === input.center.latitude && row.location.longitude === input.center.longitude

/**
 * Records the area a user chose for a mode. It does not expire, and it is not in use until the
 * mode's preferences point at it.
 *
 * Sending the same choice again under the same `requestId` returns the area made the first time,
 * whatever has changed since; another choice under that id is 409 `request_conflict`. A new
 * choice is refused with 429 `location_limit` once the user has made ten in an hour or fifty in
 * 24 hours, and with 403 `location_setting_off` when it started from the device's position while
 * the user's location setting is off.
 *
 * Takes the user's lock.
 */
export function createLocation({ db }: Pick<Deps, 'db'>, userId: string, input: CreateSearchLocation) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [made] = await tx.select().from(searchLocations).where(and(eq(searchLocations.userId, userId), eq(searchLocations.requestId, input.requestId)))
    if (made) {
      if (!sameChoice(made, input)) throw requestConflict()
      return getLocation(tx, userId, made.id)
    }
    const retryAfterSeconds = await quotaWait(tx, userId)
    if (retryAfterSeconds > 0) {
      throw new ApiError(429, 'location_limit', 'Location lookup limit reached. Try again later.', { retryAfterSeconds }, { 'Retry-After': String(retryAfterSeconds) })
    }
    if (input.origin === 'device-assisted' && !await holds(tx, locationSettingOn(userId))) {
      throw forbidden('location_setting_off', 'Enable location access in Profile → Discovery before using your current location.')
    }
    const [created] = await tx.insert(searchLocations)
      .values({ userId, mode: input.mode, origin: input.origin, areaLabel: input.areaLabel, location: input.center, requestId: input.requestId })
      .returning({ id: searchLocations.id })
    return getLocation(tx, userId, created!.id)
  })
}

/**
 * For the save of Friends or Dating preferences that is about to point at an area: the area, if
 * it is the user's, was chosen for that mode and is usable now; otherwise null. The row stays
 * locked until the transaction ends, so the purge cannot delete it before the save commits; a
 * purge that got there first makes this wait and then return null.
 *
 * Takes a row lock, so it comes after `lockUsers` in its transaction.
 */
export async function claimLocation(tx: Tx, userId: string, mode: DiscoveryMode, locationId: string) {
  const [location] = await tx.select({
    id: searchLocations.id,
    areaLabel: searchLocations.areaLabel,
    origin: searchLocations.origin,
    location: searchLocations.location,
    expiresAt: searchLocations.expiresAt,
  }).from(searchLocations).where(and(eq(searchLocations.id, locationId), usableLocation(mode, userId))).for('share')
  return location ?? null
}

/**
 * Deletes the areas that have expired, and those chosen more than a day ago that no preferences
 * point at: the ones a user moved away from, and the ones a save never followed. Preferences
 * that pointed at an expired area are left without one. Returns how many were deleted.
 */
export function purgeLocations(db: Db) {
  const unused = sql`(${searchLocations.createdAt} < now() - make_interval(hours => ${UNUSED_HOURS})
    and not exists (select 1 from ${friendsPreferences} where ${friendsPreferences.searchLocationId} = ${searchLocations.id})
    and not exists (select 1 from ${datingProfiles} where ${datingProfiles.searchLocationId} = ${searchLocations.id}))`
  const purgeable = sql`(${searchLocations.expiresAt} <= now() or ${unused})`
  return db.transaction(async tx => {
    // A row that a save has claimed is skipped. Once the rest are locked no save can claim one,
    // and the delete judges each again, so an area that a save pointed at in between is kept.
    const candidates = await tx.select({ id: searchLocations.id }).from(searchLocations).where(purgeable)
      .orderBy(searchLocations.id).limit(PURGE_BATCH).for('update', { skipLocked: true })
    if (candidates.length === 0) return 0
    const deleted = await tx.delete(searchLocations)
      .where(and(inArray(searchLocations.id, candidates.map(candidate => candidate.id)), purgeable))
      .returning({ id: searchLocations.id })
    return deleted.length
  })
}
