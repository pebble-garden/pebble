import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm'
import { conversations } from '../conversations/schema.js'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable } from '../db/index.js'
import { events } from '../events/schema.js'
import { eventColumns, takingPlace } from '../events/service.js'
import { friendsPreferences } from '../friends/schema.js'
import { notFound } from '../http/errors.js'
import { profileInterests } from '../profile/schema.js'
import { contactAllowed } from '../rules/connections.js'
import { milesBetween } from '../rules/distance.js'
import { hasSearchArea, searchPoint, type DiscoveryMode } from '../rules/location.js'
import { EVENT_PICKS_VERSION, rankEventPicks } from './scoring.js'

/** How many events a ranking reads at most: the soonest ones. */
const POOL_SIZE = 200

/**
 * The other person of a chat the viewer is in. 404 when there is no such chat for the viewer or
 * the two may not reach each other, without saying which.
 */
async function peerOf(db: Queryable, viewerId: string, conversationId: string) {
  const [chat] = await db
    .select({
      peerId: sql<string>`case when ${conversations.userA} = ${viewerId}::uuid then ${conversations.userB} else ${conversations.userA} end`,
      open: contactAllowed(conversations.userA, conversations.userB),
    })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), or(eq(conversations.userA, viewerId), eq(conversations.userB, viewerId))))
  if (!chat?.open) throw notFound('not_found', 'This conversation is unavailable.')
  return chat.peerId
}

interface Area {
  mode: DiscoveryMode
  radiusMiles: number
}

/** The area a person looks for others in: their Friends area, or else their Dating area, with its radius. */
async function areaOf(db: Queryable, userId: string): Promise<Area | null> {
  const [friends] = await db.select({ radiusMiles: friendsPreferences.radiusMiles }).from(friendsPreferences)
    .where(and(eq(friendsPreferences.userId, userId), hasSearchArea('friends', userId)))
  if (friends) return { mode: 'friends', radiusMiles: friends.radiusMiles }
  const [dating] = await db.select({ radiusMiles: datingProfiles.radiusMiles }).from(datingProfiles)
    .where(and(eq(datingProfiles.userId, userId), hasSearchArea('dating', userId)))
  return dating?.radiusMiles ? { mode: 'dating', radiusMiles: dating.radiusMiles } : null
}

/** A person's interests as their profile shows them, in a fixed order. */
async function interestsOf(db: Queryable, userId: string) {
  const rows = await db.select({ label: profileInterests.label }).from(profileInterests)
    .where(eq(profileInterests.userId, userId))
    .orderBy(sql`${profileInterests.label} collate "C"`)
  return rows.map(row => row.label)
}

/**
 * An event's distance in miles, to a tenth, from the middle of a person's area: null when the
 * person has no area or the event no place. The middle itself is never read out of the database.
 */
const distanceFrom = (userId: string, area: Area | null): SQL<number | null> =>
  area ? sql`round(${milesBetween(events.location, searchPoint(area.mode, userId))}::numeric, 1)::float8` : sql`null::float8`

/** Whether an event may be picked for a person at that distance: inside their area, or at no known distance. */
const inside = (distance: SQL<number | null>, area: Area | null) => (area ? sql`coalesce(${distance} <= ${area.radiusMiles}, true)` : undefined)

/**
 * Up to three events the viewer and the other person of a chat could go to together, best first,
 * each with the interest that suggests it. Events are those taking place and starting within two
 * weeks; one with a known place must lie inside the search area of each person who has one.
 * The answer carries an event's public fields only: no distance, radius or interest list.
 */
export async function pickEvents(db: Queryable, viewerId: string, conversationId: string) {
  const peerId = await peerOf(db, viewerId, conversationId)
  const [viewerArea, peerArea, viewerInterests, peerInterests] = await Promise.all([
    areaOf(db, viewerId), areaOf(db, peerId), interestsOf(db, viewerId), interestsOf(db, peerId),
  ])
  const viewerDistanceMiles = distanceFrom(viewerId, viewerArea)
  const peerDistanceMiles = distanceFrom(peerId, peerArea)
  const candidates = await db.select({ event: eventColumns, viewerDistanceMiles, peerDistanceMiles }).from(events)
    .where(and(
      takingPlace,
      sql`${events.startsAt} >= now() and ${events.startsAt} < now() + interval '14 days'`,
      inside(viewerDistanceMiles, viewerArea),
      inside(peerDistanceMiles, peerArea),
    ))
    .orderBy(asc(events.startsAt), asc(events.id))
    .limit(POOL_SIZE)

  const picks = rankEventPicks({
    viewerInterests, peerInterests, viewerRadiusMiles: viewerArea?.radiusMiles ?? null, peerRadiusMiles: peerArea?.radiusMiles ?? null, candidates,
  }, new Date())
  return { picks: picks.map(({ event, reason }) => ({ event: { ...event, distanceMiles: null }, reason })), algorithmVersion: EVENT_PICKS_VERSION }
}
