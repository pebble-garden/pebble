import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { DiscoveryCard, SharedAvailability } from '../../../shared/discovery-details.js'
import type { Queryable } from '../db/index.js'
import { searchLocations } from '../locations/schema.js'
import { profileInterests } from '../profile/schema.js'
import { profileViews } from '../profile/service.js'
import { contactAllowed, requestPending } from '../rules/connections.js'
import { milesBetween, withinMiles } from '../rules/distance.js'
import { searchPoint, type DiscoveryMode } from '../rules/location.js'
import { ref, type UserRef } from '../rules/sql.js'
import { availabilityIntervals, sharedAvailability, type Interval } from '../schedule/availability.js'
import { preferencesOf } from './search-area.js'

// The two steps Friends and Dating share when they recommend people. First the pool: the
// nearest people the mode may show the viewer, each with what the mode scores them by. The
// mode ranks the pool in TypeScript. Then the cards: the best ranked, checked once more
// against the mode's rule, with what the profile module shows of each in the mode.

/** What makes a listing a Friends or a Dating one. */
export interface DiscoveryRules {
  mode: DiscoveryMode
  /** Whether a user takes part in the mode right now. */
  takesPart: (user: UserRef) => SQL<boolean>
  /** Whether the mode may show two people to each other (`rules/friends.ts`, `rules/dating.ts`). */
  pairAllowed: (a: UserRef, b: UserRef) => SQL<boolean>
}

/** What both modes score a person by. */
export interface PoolSignals {
  interests: string[]
  intervals: Interval[] | null
}

/** A person in the pool, with what scoring needs to know about the distance between the two. */
export interface PoolCandidate {
  id: string
  distanceMiles: number
  viewerRadiusMiles: number
  candidateRadiusMiles: number
}

/**
 * Whether two people have neither a request waiting nor a connection. Discovery shows nobody
 * the viewer has already asked, been asked by or connected with.
 */
const unconnected = (a: UserRef, b: UserRef): SQL<boolean> => sql`not (${contactAllowed(a, b)} or ${requestPending(a, b)})`

/** A user's interest labels as a `text[]`, in plain byte order. */
function interestLabels(user: UserRef): SQL<string[]> {
  const i = alias(profileInterests, 'pool_interest')
  return sql`(select coalesce(array_agg(${i.label} order by ${i.label} collate "C"), '{}') from ${profileInterests} as ${i} where ${i.userId} = ${ref(user)})`
}

type PoolRow = {
  is_viewer: boolean
  id: string
  distance_miles: number
  viewer_radius_miles: number
  candidate_radius_miles: number
  interests: string[]
  intervals: Interval[] | null
  signals: object
}

/**
 * The people a mode scores for a viewer, in one statement: everyone whose search area lies
 * within the viewer's radius and whom the mode may show the viewer, less those the client
 * left out and those the viewer already has a request or connection with; of these the
 * `maxCandidates` nearest. `signals` adds the mode's own signals of a user as a jsonb object,
 * which comes back spread over each entry. Null when the viewer does not take part in the mode.
 *
 * The statement works outwards from the viewer. `in_range` finds the search areas within the
 * viewer's radius through the spatial index and, as an area counts only for its owner
 * (`rules/location.ts`), each owner's preferences through their primary key, nearest first. It
 * is materialized so that the planner cannot start from any other table. The mode's rule then
 * runs on those people in that order and stops once `maxCandidates` have passed, so a crowded
 * area costs no more than its nearest people.
 */
export async function scoringPool<Signals extends object>(db: Queryable, rules: DiscoveryRules, pool: {
  viewerId: string
  excludedIds: readonly string[]
  maxCandidates: number
  signals: (user: UserRef) => SQL
}): Promise<{ viewer: PoolSignals & Signals, candidates: (PoolSignals & Signals & PoolCandidate)[] } | null> {
  const { viewerId } = pool
  const preferences = preferencesOf[rules.mode]
  const mine = alias(preferences, 'pool_mine')
  const theirs = alias(preferences, 'pool_theirs')
  const area = alias(searchLocations, 'pool_area')
  const signalsOf = (user: SQL) => sql`${interestLabels(user)} as interests, ${availabilityIntervals(user)} as intervals, ${pool.signals(user)} as signals`
  const { rows } = await db.execute<PoolRow>(sql`
    with viewer as (
      select ${mine.userId} as id, ${mine.radiusMiles} as radius, ${searchPoint(rules.mode, viewerId)} as point
      from ${preferences} as ${mine}
      where ${mine.userId} = ${ref(viewerId)} and ${rules.takesPart(viewerId)}
    ), in_range as materialized (
      select ${theirs.userId} as id, ${theirs.radiusMiles} as radius, ${milesBetween(sql`viewer.point`, area.location)} as distance
      from viewer
      join ${searchLocations} as ${area} on ${withinMiles(area.location, sql`viewer.point`, sql`viewer.radius`)}
      join ${preferences} as ${theirs} on ${theirs.userId} = ${area.userId} and ${theirs.searchLocationId} = ${area.id}
      where ${theirs.userId} <> viewer.id and ${theirs.userId} <> all(${sql.param(pool.excludedIds)}::uuid[])
      order by distance, ${theirs.userId}
    ), nearest as (
      select in_range.id, in_range.radius, in_range.distance
      from in_range
      where ${rules.pairAllowed(viewerId, sql`in_range.id`)} and ${unconnected(viewerId, sql`in_range.id`)}
      order by in_range.distance, in_range.id
      limit ${pool.maxCandidates}
    )
    select true as is_viewer, viewer.id, null::float8 as distance_miles, viewer.radius as viewer_radius_miles, null::smallint as candidate_radius_miles,
      ${signalsOf(sql`viewer.id`)}
    from viewer
    union all
    select false, nearest.id, nearest.distance, (select radius from viewer), nearest.radius,
      ${signalsOf(sql`nearest.id`)}
    from nearest`)
  const own = rows.find(row => row.is_viewer)
  if (!own) return null
  const scored = (row: PoolRow) => ({ interests: row.interests, intervals: row.intervals, ...row.signals as Signals })
  return {
    viewer: scored(own),
    candidates: rows.filter(row => !row.is_viewer).map(row => ({
      ...scored(row), id: row.id, distanceMiles: row.distance_miles, viewerRadiusMiles: row.viewer_radius_miles, candidateRadiusMiles: row.candidate_radius_miles,
    })),
  }
}

type CardRow = {
  id: string
  area_distance_miles: number
  shared_availability: SharedAvailability | null
}

/**
 * Cards for the first `limit` of the ranked people the mode may still show the viewer, in
 * ranked order. Someone who stopped qualifying since the pool was read is passed over.
 */
export async function discoveryCards(db: Queryable, rules: DiscoveryRules, cards: {
  viewerId: string
  rankedIds: readonly string[]
  limit: number
}): Promise<DiscoveryCard[]> {
  const { viewerId } = cards
  if (cards.rankedIds.length === 0) return []
  const { rows } = await db.execute<CardRow>(sql`
    select shown.id,
      ceil(${milesBetween(searchPoint(rules.mode, viewerId), searchPoint(rules.mode, sql`shown.id`))})::int as area_distance_miles,
      ${sharedAvailability(viewerId, sql`shown.id`)} as shared_availability
    from (
      select ranked.id, ranked.position
      from unnest(${sql.param(cards.rankedIds)}::uuid[]) with ordinality as ranked(id, position)
      where ${rules.pairAllowed(viewerId, sql`ranked.id`)} and ${unconnected(viewerId, sql`ranked.id`)}
      order by ranked.position
      limit ${cards.limit}
    ) as shown
    order by shown.position`)
  const views = await profileViews(db, viewerId, rules.mode, rows.map(row => row.id))
  return rows.flatMap(row => {
    const view = views.get(row.id)
    if (!view) return []
    const { id, displayName, age, city, bio, interests, details, prompts, photos } = view
    return [{
      id, displayName, photoId: photos[0]?.id ?? null, age, city, bio, interests, details,
      prompts: prompts.map(({ id: promptId, answer }) => ({ id: promptId, answer })),
      photoIds: photos.map(photo => photo.id),
      areaDistanceMiles: row.area_distance_miles,
      sharedAvailability: row.shared_availability,
    }]
  })
}
