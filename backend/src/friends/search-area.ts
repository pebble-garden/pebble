import { and, eq } from 'drizzle-orm'
import type { SearchArea } from '../../../shared/friends-search-preferences.js'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable, Tx } from '../db/index.js'
import { badRequest } from '../http/errors.js'
import { searchLocations } from '../locations/schema.js'
import { hasSearchArea, type DiscoveryMode } from '../rules/location.js'
import { holds } from '../rules/sql.js'
import { friendsPreferences } from './schema.js'

// Friends and Dating preferences each point at the search area their owner chose for that
// mode. A save that names an area goes through both checks here, one on each side of its write.

/** The table that holds a mode's preferences, and with them the pointer to its search area. */
export const preferencesOf = { friends: friendsPreferences, dating: datingProfiles }

const unavailable = () => badRequest('search_area_unavailable', 'Your search area expired or changed. Choose it again; nothing was saved.')

/**
 * Before the write: refuses an area that is not the user's or was not chosen for this mode.
 * The row stays locked until the transaction ends, so it cannot be deleted under the pointer.
 */
export async function holdSearchArea(tx: Tx, mode: DiscoveryMode, userId: string, searchLocationId: string) {
  const [area] = await tx.select({ id: searchLocations.id }).from(searchLocations)
    .where(and(eq(searchLocations.id, searchLocationId), eq(searchLocations.userId, userId), eq(searchLocations.mode, mode)))
    .for('share')
  if (!area) throw unavailable()
}

/** After the write: refuses, undoing the save, when the area now pointed at cannot be used. */
export async function requireUsableSearchArea(tx: Tx, mode: DiscoveryMode, userId: string) {
  if (!await holds(tx, hasSearchArea(mode, userId))) throw unavailable()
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
