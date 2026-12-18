import { and, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable } from '../db/index.js'
import { friendsPreferences } from '../friends/schema.js'
import { searchLocations } from '../locations/schema.js'
import { settings } from '../settings/schema.js'
import { ref, type UserRef } from './sql.js'

export type DiscoveryMode = 'friends' | 'dating'

// A user's search area for a mode is the `search_locations` row their preferences for that mode
// point at. It is usable while it belongs to them, was chosen for that mode and has not expired.
// One that started from the device's position also needs the user's location setting on, so
// switching the setting off stops its use at once.

const preferencesOf = { friends: friendsPreferences, dating: datingProfiles }

/** Whether the user has switched the location setting on. It is off until they do. */
export function locationSettingOn(user: UserRef): SQL<boolean> {
  const s = alias(settings, 'location_settings')
  return sql`exists (select 1 from ${settings} as ${s} where ${s.userId} = ${ref(user)} and ${s.location})`
}

function usable(location: Record<'userId' | 'mode' | 'expiresAt' | 'origin', SQLWrapper>, mode: DiscoveryMode, user: SQL) {
  return sql`${location.userId} = ${user} and ${location.mode} = ${mode}
    and (${location.expiresAt} is null or ${location.expiresAt} > now())
    and (${location.origin} <> 'device-assisted' or ${locationSettingOn(user)})`
}

/**
 * Whether a row of `search_locations` could serve as the user's search area for a mode right now,
 * whether or not their preferences point at it. A filter for queries on that table.
 */
export const usableLocation = (mode: DiscoveryMode, user: UserRef): SQL<boolean> => sql`(${usable(searchLocations, mode, ref(user))})`

/**
 * The position of the user's usable search area for a mode, as a scalar `geography_point`
 * expression; null when they have none. Feed it to `milesBetween` and `withinMiles`.
 */
export function searchPoint(mode: DiscoveryMode, user: UserRef): SQL {
  const preferences = alias(preferencesOf[mode], `${mode}_area_preferences`)
  const location = alias(searchLocations, `${mode}_area`)
  return sql`(select ${location.location} from ${preferencesOf[mode]} as ${preferences} join ${searchLocations} as ${location} on ${location.id} = ${preferences.searchLocationId}
    where ${preferences.userId} = ${ref(user)} and ${usable(location, mode, ref(user))})`
}

/** Whether the user has a usable search area for a mode. */
export const hasSearchArea = (mode: DiscoveryMode, user: UserRef): SQL<boolean> => sql`(${searchPoint(mode, user)} is not null)`

/** The user's usable search area for a mode, or null. */
export async function searchArea(db: Queryable, mode: DiscoveryMode, userId: string) {
  const preferences = preferencesOf[mode]
  const [row] = await db.select({
    id: searchLocations.id,
    areaLabel: searchLocations.areaLabel,
    origin: searchLocations.origin,
    location: searchLocations.location,
    expiresAt: searchLocations.expiresAt,
  }).from(preferences)
    .innerJoin(searchLocations, eq(searchLocations.id, preferences.searchLocationId))
    .where(and(eq(preferences.userId, userId), usable(searchLocations, mode, ref(userId))))
  return row ?? null
}
