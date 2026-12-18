import { and, eq, inArray, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { DatingRecommendations, DatingRecommendationsRequest, DatingStatus, SetDatingEnabled } from '../../../shared/dating-live.js'
import { completeDatingProfile, emptyDatingProfile, validDatingTransition, type DatingPreferences, type DatingProfile, type SaveDatingPreferences } from '../../../shared/dating.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import type { CardContent } from '../friends/card-content.js'
import { discoveryCards, scoringPool, type DiscoveryRules } from '../friends/discovery.js'
import { holdSearchArea, requireUsableSearchArea, savedSearchArea } from '../friends/search-area.js'
import { badRequest, conflict } from '../http/errors.js'
import { checkRevision } from '../http/revision.js'
import { userIsAdult } from '../rules/age.js'
import { requestConnection } from '../rules/connections.js'
import { datingEligible, datingPairAllowed, datingTargetColumns } from '../rules/dating.js'
import { datingDiscoveryOn, discoveryAllowed, profileReady } from '../rules/discovery.js'
import { hasSearchArea } from '../rules/location.js'
import { holds, ref, type UserRef } from '../rules/sql.js'
import { datingProfiles } from './schema.js'
import { datingConfig, rankDatingPool, type DatingSignals } from './scoring.js'

const setupRequired = (message: string) => conflict('dating_setup_required', message)

type Row = typeof datingProfiles.$inferSelect

/** The details as their owner wrote them. The table's checks keep `intent` and `style` to the choices. */
const detailsOf = (row: Pick<Row, 'gender' | 'sexuality' | 'intent' | 'style' | 'heightInches' | 'showGender' | 'showSexuality' | 'showHeight' | 'clarifiedTargets'>): DatingProfile => ({
  gender: row.gender,
  sexuality: row.sexuality,
  intent: row.intent as DatingProfile['intent'],
  style: row.style as DatingProfile['style'],
  heightInches: row.heightInches,
  visibility: { gender: row.showGender, sexuality: row.showSexuality, height: row.showHeight },
  clarifiedTargets: row.clarifiedTargets,
})

/** The user's Dating preferences: empty details, no search and Dating off, at revision 0, until they save. */
export async function getDatingPreferences(db: Queryable, userId: string): Promise<DatingPreferences> {
  const [row] = await db.select().from(datingProfiles).where(eq(datingProfiles.userId, userId))
  if (!row) return { revision: 0, enabled: false, profile: emptyDatingProfile(), search: null }
  const { ageMin, ageMax, radiusMiles } = row
  return {
    revision: row.revision,
    enabled: row.enabled,
    profile: detailsOf(row),
    search: ageMin === null || ageMax === null || radiusMiles === null ? null : { ageMin, ageMax, radiusMiles, searchArea: await savedSearchArea(db, 'dating', userId) },
  }
}

/**
 * Saves the whole of the details and the search, and works out again who their owner is shown
 * to. It never changes `enabled`. Refused with:
 *
 * - 400 `identity_change_keeps_targets` when gender or sexuality changes and the people to
 *   meet were not cleared in the same save;
 * - 409 `dating_enabled` when Dating is on and the save would leave the details incomplete or
 *   the search without an area;
 * - 400 `search_area_unavailable` unless a named search area is the user's own, chosen for
 *   Dating and still usable.
 */
export async function saveDatingPreferences({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SaveDatingPreferences) {
  const { profile, search } = input
  const searchLocationId = search?.searchLocationId ?? null
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [current] = await tx.select({ revision: datingProfiles.revision, gender: datingProfiles.gender, sexuality: datingProfiles.sexuality, enabled: datingProfiles.enabled })
      .from(datingProfiles).where(eq(datingProfiles.userId, userId))
    checkRevision(current?.revision ?? 0, input.expectedRevision)
    if (!validDatingTransition(current ?? null, profile)) {
      throw badRequest('identity_change_keeps_targets', 'Clear who you want to meet when you change your gender or sexuality, then choose again.')
    }
    if (current?.enabled && !(completeDatingProfile(profile) && searchLocationId !== null)) {
      throw conflict('dating_enabled', 'Pause Dating before removing details or the search area it needs.')
    }
    if (searchLocationId !== null) await holdSearchArea(tx, 'dating', userId, searchLocationId)
    const values = {
      gender: profile.gender,
      sexuality: profile.sexuality,
      intent: profile.intent,
      style: profile.style,
      heightInches: profile.heightInches,
      showGender: profile.visibility.gender,
      showSexuality: profile.visibility.sexuality,
      showHeight: profile.visibility.height,
      clarifiedTargets: profile.clarifiedTargets,
      ...datingTargetColumns(profile),
      ageMin: search?.ageMin ?? null,
      ageMax: search?.ageMax ?? null,
      radiusMiles: search?.radiusMiles ?? null,
      searchLocationId,
    }
    await tx.insert(datingProfiles).values({ userId, revision: 1, ...values }).onConflictDoUpdate({
      target: datingProfiles.userId,
      set: { ...values, revision: sql`${datingProfiles.revision} + 1`, updatedAt: sql`now()` },
    })
    if (searchLocationId !== null) await requireUsableSearchArea(tx, 'dating', userId)
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getDatingPreferences(tx, userId)
  })
}

/**
 * Whether the user could take part in Dating, by `datingEligible`, whether they chose to, and
 * the first thing that is missing when they do not take part, in the order setup asks for things.
 */
export async function getDatingStatus(db: Queryable, userId: string): Promise<DatingStatus> {
  const d = alias(datingProfiles, 'status_dating')
  const { rows } = await db.execute<{
    adult: boolean, discovery_on: boolean, profile_ready: boolean, area_ready: boolean, eligible: boolean
    revision: string | null, enabled: boolean | null, gender: string | null, sexuality: string | null, intent: string | null, style: string | null
    clarified_targets: string[] | null, search_saved: boolean | null, area_chosen: boolean | null
  }>(sql`select ${userIsAdult(userId)} as adult,
      (${discoveryAllowed(userId)} and ${datingDiscoveryOn(userId)}) as discovery_on,
      ${profileReady(userId)} as profile_ready,
      ${hasSearchArea('dating', userId)} as area_ready,
      ${datingEligible(userId)} as eligible,
      ${d.revision} as revision, ${d.enabled} as enabled, ${d.gender} as gender, ${d.sexuality} as sexuality, ${d.intent} as intent, ${d.style} as style,
      ${d.clarifiedTargets} as clarified_targets, ${d.ageMin} is not null as search_saved, ${d.searchLocationId} is not null as area_chosen
    from (select 1) as one left join ${datingProfiles} as ${d} on ${d.userId} = ${ref(userId)}`)
  const state = rows[0]!
  const enabled = state.enabled ?? false
  const complete = completeDatingProfile({
    gender: state.gender ?? '', sexuality: state.sexuality ?? '', intent: state.intent ?? '', style: state.style ?? '', clarifiedTargets: state.clarified_targets ?? [],
  })
  const missing = !state.adult ? 'age'
    : !state.discovery_on ? 'discovery_off'
    : !complete ? 'profile'
    : !state.search_saved || !state.area_chosen ? 'preferences'
    : !state.area_ready ? 'location'
    : 'unavailable'
  return {
    eligible: state.eligible,
    enabled,
    reason: !state.eligible ? missing : enabled ? null : 'paused',
    profileReady: state.profile_ready,
    areaReady: state.area_ready,
    revision: Number(state.revision ?? 0),
  }
}

/**
 * Switches taking part in Dating on or off and moves the preferences' revision on. Switching
 * on is refused with 409 `dating_setup_required` unless the user is eligible; switching off
 * is always possible, also once the search area has expired.
 */
export async function setDatingEnabled({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SetDatingEnabled) {
  const { enabled } = input
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [current] = await tx.select({ revision: datingProfiles.revision }).from(datingProfiles).where(eq(datingProfiles.userId, userId))
    checkRevision(current?.revision ?? 0, input.expectedRevision)
    if (enabled && !await holds(tx, datingEligible(userId))) {
      throw setupRequired('Dating is unavailable for this selection. Check saved details, adult eligibility, discovery and current location.')
    }
    await tx.insert(datingProfiles).values({ userId, revision: 1, enabled }).onConflictDoUpdate({
      target: datingProfiles.userId,
      set: { enabled, revision: sql`${datingProfiles.revision} + 1`, updatedAt: sql`now()` },
    })
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getDatingStatus(tx, userId)
  })
}

/** Taking part in Dating is being eligible and having chosen to. */
function takesPart(user: UserRef) {
  const d = alias(datingProfiles, 'taking_part')
  return sql<boolean>`(${datingEligible(user)} and exists (select 1 from ${datingProfiles} as ${d} where ${d.userId} = ${ref(user)} and ${d.enabled}))`
}

const dating: DiscoveryRules = { mode: 'dating', takesPart, pairAllowed: datingPairAllowed }

/**
 * The next people Dating shows the viewer: the nearest hundred it may show are scored
 * (`scoring.ts`), and the best of them become cards. A card adds what the person is looking
 * for, and their gender, sexuality and height where they chose to show them. Refused with 409
 * `dating_setup_required` when the viewer does not take part in Dating.
 */
export async function datingRecommendations(db: Queryable, cardContent: CardContent, viewerId: string, request: DatingRecommendationsRequest): Promise<DatingRecommendations> {
  const i = alias(datingProfiles, 'pool_intention')
  const pool = await scoringPool<Pick<DatingSignals, 'intention'>>(db, dating, {
    viewerId,
    excludedIds: request.excludedIds,
    maxCandidates: datingConfig.maxCandidates,
    signals: user => sql`jsonb_build_object('intention', (select ${i.intent} from ${datingProfiles} as ${i} where ${i.userId} = ${ref(user)}))`,
  })
  if (!pool) throw setupRequired('Dating requires an eligible adult profile, saved preferences and a confirmed search area. Review your Dating setup.')
  const rankedIds = rankDatingPool(pool.viewer, pool.candidates).slice(0, datingConfig.maxProjectionCandidates).map(candidate => candidate.id)
  const cards = await discoveryCards(db, dating, cardContent, { viewerId, rankedIds, limit: request.limit })
  const shown = cards.length === 0 ? [] : await db.select({
    id: datingProfiles.userId,
    intent: datingProfiles.intent,
    style: datingProfiles.style,
    gender: sql<string | null>`case when ${datingProfiles.showGender} then ${datingProfiles.gender} end`,
    sexuality: sql<string | null>`case when ${datingProfiles.showSexuality} then ${datingProfiles.sexuality} end`,
    heightInches: sql<number | null>`case when ${datingProfiles.showHeight} then ${datingProfiles.heightInches} end`,
  }).from(datingProfiles).where(and(inArray(datingProfiles.userId, cards.map(card => card.id)), datingPairAllowed(viewerId, datingProfiles.userId)))
  const facts = new Map(shown.map(({ id, ...fact }) => [id, fact]))
  return {
    candidates: cards.flatMap(card => {
      const fact = facts.get(card.id)
      return fact ? [{ ...card, ...fact }] : []
    }),
    algorithmVersion: datingConfig.version,
  }
}

/** Asks to connect with someone Dating showed. Two people who ask each other are connected at once. */
export function requestDate(deps: Pick<Deps, 'db' | 'realtime'>, actorId: string, targetId: string) {
  return deps.db.transaction(tx => requestConnection(deps, tx, { actorId, targetId, mode: 'dating' }))
}
