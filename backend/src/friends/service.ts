import { eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { FriendsRecommendations, FriendsRecommendationsRequest, FriendsStatus } from '../../../shared/friends-discovery.js'
import type { FriendsSearchPreferences, SaveFriendsSearchPreferences } from '../../../shared/friends-search-preferences.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { conflict } from '../http/errors.js'
import { checkRevision } from '../http/revision.js'
import { profiles } from '../profile/schema.js'
import { ageOf } from '../rules/age.js'
import { requestConnection } from '../rules/connections.js'
import { discoveryAllowed, friendsDiscoveryOn, onboarded, profileReady } from '../rules/discovery.js'
import { friendsEligible, friendsPairAllowed } from '../rules/friends.js'
import { hasSearchArea } from '../rules/location.js'
import { holds, ref } from '../rules/sql.js'
import type { CardContent } from './card-content.js'
import { discoveryCards, scoringPool, type DiscoveryRules } from './discovery.js'
import { friendsPreferences } from './schema.js'
import { friendsConfig, rankFriendsPool, type FriendsSignals } from './scoring.js'
import { holdSearchArea, requireUsableSearchArea, savedSearchArea } from './search-area.js'

const setupRequired = () => conflict('friends_setup_required', 'Friends discovery requires an eligible adult profile and current search preferences. Review your profile and Friends preferences.')

/** The user's Friends preferences: none, at revision 0, until they save. */
export async function getFriendsPreferences(db: Queryable, userId: string): Promise<FriendsSearchPreferences> {
  const [row] = await db.select({
    revision: friendsPreferences.revision,
    ageMin: friendsPreferences.ageMin,
    ageMax: friendsPreferences.ageMax,
    radiusMiles: friendsPreferences.radiusMiles,
    goals: friendsPreferences.goals,
  }).from(friendsPreferences).where(eq(friendsPreferences.userId, userId))
  if (!row) return { revision: 0, preferences: null }
  const { revision, ...preferences } = row
  return { revision, preferences: { ...preferences, searchArea: await savedSearchArea(db, 'friends', userId) } }
}

/**
 * Saves the whole of the Friends preferences. A search area must be the user's own, chosen
 * for Friends and still usable, or the save is refused with 400 `search_area_unavailable`.
 * Saving does not start Friends discovery; `startFriends` does.
 */
export async function saveFriendsPreferences({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SaveFriendsSearchPreferences) {
  const { expectedRevision, ...values } = input
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [current] = await tx.select({ revision: friendsPreferences.revision }).from(friendsPreferences).where(eq(friendsPreferences.userId, userId))
    checkRevision(current?.revision ?? 0, expectedRevision)
    if (values.searchLocationId !== null) await holdSearchArea(tx, 'friends', userId, values.searchLocationId)
    await tx.insert(friendsPreferences).values({ userId, revision: 1, ...values }).onConflictDoUpdate({
      target: friendsPreferences.userId,
      set: { ...values, revision: sql`${friendsPreferences.revision} + 1`, updatedAt: sql`now()` },
    })
    if (values.searchLocationId !== null) await requireUsableSearchArea(tx, 'friends', userId)
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getFriendsPreferences(tx, userId)
  })
}

/**
 * Whether the user takes part in Friends, by `friendsEligible`, and the first thing that is
 * missing when they do not, in the order setup asks for things.
 */
export async function getFriendsStatus(db: Queryable, userId: string): Promise<FriendsStatus> {
  const p = alias(profiles, 'status_profile')
  const f = alias(friendsPreferences, 'status_preferences')
  const { rows } = await db.execute<{
    onboarded: boolean, age: number | null, discovery_on: boolean, profile_ready: boolean, area_chosen: boolean, area_ready: boolean, eligible: boolean
  }>(sql`select ${onboarded(userId)} as onboarded,
    (select ${ageOf(p.birthdate)} from ${profiles} as ${p} where ${p.userId} = ${ref(userId)}) as age,
    (${discoveryAllowed(userId)} and ${friendsDiscoveryOn(userId)}) as discovery_on,
    ${profileReady(userId)} as profile_ready,
    exists (select 1 from ${friendsPreferences} as ${f} where ${f.userId} = ${ref(userId)} and ${f.searchLocationId} is not null) as area_chosen,
    ${hasSearchArea('friends', userId)} as area_ready,
    ${friendsEligible(userId)} as eligible`)
  const state = rows[0]!
  const reason = state.eligible ? null
    : !state.onboarded ? 'profile'
    : state.age === null || state.age < 18 || state.age > 99 ? 'age'
    : !state.discovery_on ? 'discovery_off'
    : !state.profile_ready ? 'profile'
    : !state.area_chosen ? 'preferences'
    : !state.area_ready ? 'location'
    // Everything is in place except that Friends was never started.
    : 'preferences'
  return { eligible: state.eligible, reason, profileReady: state.profile_ready, areaReady: state.area_ready }
}

/**
 * Starts showing the user in Friends, once and for good. Refused with 409
 * `friends_setup_required` unless starting is all that was missing. Starting again changes nothing.
 */
export async function startFriends({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    await tx.update(friendsPreferences).set({ setupStarted: true }).where(eq(friendsPreferences.userId, userId))
    if (!await holds(tx, friendsEligible(userId))) throw setupRequired()
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getFriendsStatus(tx, userId)
  })
}

const friends: DiscoveryRules = { mode: 'friends', takesPart: friendsEligible, pairAllowed: friendsPairAllowed }

/**
 * The next people Friends shows the viewer: the nearest hundred it may show are scored
 * (`scoring.ts`), and the best of them become cards. Refused with 409 `friends_setup_required`
 * when the viewer does not take part in Friends.
 */
export async function friendsRecommendations(db: Queryable, cardContent: CardContent, viewerId: string, request: FriendsRecommendationsRequest): Promise<FriendsRecommendations> {
  const g = alias(friendsPreferences, 'pool_goals')
  const pool = await scoringPool<Pick<FriendsSignals, 'goals'>>(db, friends, {
    viewerId,
    excludedIds: request.excludedIds,
    maxCandidates: friendsConfig.maxCandidates,
    signals: user => sql`jsonb_build_object('goals', (select ${g.goals} from ${friendsPreferences} as ${g} where ${g.userId} = ${ref(user)}))`,
  })
  if (!pool) throw setupRequired()
  const rankedIds = rankFriendsPool(pool.viewer, pool.candidates).slice(0, friendsConfig.maxProjectionCandidates).map(candidate => candidate.id)
  return {
    candidates: await discoveryCards(db, friends, cardContent, { viewerId, rankedIds, limit: request.limit }),
    algorithmVersion: friendsConfig.version,
  }
}

/** Asks to connect with someone Friends showed. Two people who ask each other are connected at once. */
export function requestFriend(deps: Pick<Deps, 'db' | 'realtime'>, actorId: string, targetId: string) {
  return deps.db.transaction(tx => requestConnection(deps, tx, { actorId, targetId, mode: 'friends' }))
}
