import { eq } from 'drizzle-orm'
import type { SearchArea } from '../../../shared/friends-search-preferences.js'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable, Tx } from '../db/index.js'
import { badRequest } from '../http/errors.js'
import { searchLocations } from '../locations/schema.js'
import { claimLocation } from '../locations/service.js'
import { hasSearchArea, type DiscoveryMode } from '../rules/location.js'
import { friendsPreferences } from './schema.js'

// Friends and Dating preferences each point at the search area their owner chose for that
// mode. A save that names an area claims it from the locations module first.

/** The table that holds a mode's preferences, and with them the pointer to its search area. */
export const preferencesOf = { friends: friendsPreferences, dating: datingProfiles }

/**
 * Before a save points the preferences of a mode at an area: refuses with 400
 * `search_area_unavailable` an area that is not the user's, was not chosen for this mode or
 * cannot be used now (`claimLocation`). The claim lasts until the transaction ends, so the purge
 * cannot delete the area under the pointer. Takes a row lock, so it comes after `lockUsers`.
 */
export async function claimSearchArea(tx: Tx, mode: DiscoveryMode, userId: string, searchLocationId: string) {
  if (!await claimLocation(tx, userId, mode, searchLocationId)) {
    throw badRequest('search_area_unavailable', 'Your search area expired or changed. Choose it again; nothing was saved.')
  }
}

/**
 * The search area the user's preferences for a mode point at, as its owner sees it: null when
 * they point at none, and `usable` by `rules/location.ts`.
 */
export async function savedSearchArea(db: Queryable, mode: DiscoveryMode, userId: string): Promise<SearchArea | null> {
  const preferences = preferencesOf[mode]
  const [area] = await db.select({ id: searchLocations.id, areaLabel: searchLocations.areaLabel, usable: hasSearchArea(mode, userId) })
    .from(preferences).innerJoin(searchLocations, eq(searchLocations.id, preferences.searchLocationId))
    .where(eq(preferences.userId, userId))
  return area ?? null
}
