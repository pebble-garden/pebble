import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { datingTargets, type DatingProfile } from '../../../shared/dating.js'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable } from '../db/index.js'
import { profiles } from '../profile/schema.js'
import { ageOf } from './age.js'
import { notBlocked } from './blocks.js'
import { datingDiscoveryOn, discoveryAllowed, profileReady } from './discovery.js'
import { withinMiles } from './distance.js'
import { hasSearchArea, searchPoint } from './location.js'
import { holds, ref, type UserRef } from './sql.js'

/**
 * The stored form of who a Dating profile's owner wants to meet. Every save of a Dating profile
 * writes these two columns from the profile being saved, so that pairs can be matched in SQL.
 */
export function datingTargetColumns(profile: Pick<DatingProfile, 'gender' | 'sexuality' | 'clarifiedTargets'>) {
  const targets = datingTargets(profile)
  return { targetsAnyone: targets === 'all', targetGenders: targets === 'all' || targets === null ? [] : targets }
}

/**
 * Whether the user could take part in Dating: admitted to discovery with Dating discovery on, a
 * ready profile, complete Dating details that settle who they want to meet, a saved search and
 * a usable Dating search area. Whether they do take part is their `enabled` choice on top.
 */
export function datingEligible(user: UserRef): SQL<boolean> {
  const d = alias(datingProfiles, 'eligible_dating')
  return sql`(${discoveryAllowed(user)} and ${datingDiscoveryOn(user)} and ${profileReady(user)}
    and exists (select 1 from ${datingProfiles} as ${d} where ${d.userId} = ${ref(user)}
      and ${d.gender} <> '' and ${d.sexuality} <> '' and ${d.intent} <> '' and ${d.style} <> ''
      and (${d.targetsAnyone} or cardinality(${d.targetGenders}) > 0)
      and ${d.ageMin} is not null)
    and ${hasSearchArea('dating', user)})`
}

/**
 * Whether Dating may show two people to each other and let one request the other: both are
 * eligible and enabled, neither has blocked the other, each wants to meet the other's gender,
 * each is within the other's age range, and their search areas are no further apart than the
 * smaller of their two radii.
 */
export function datingPairAllowed(a: UserRef, b: UserRef): SQL<boolean> {
  const mine = alias(datingProfiles, 'dating_pair_mine')
  const theirs = alias(datingProfiles, 'dating_pair_theirs')
  const me = alias(profiles, 'dating_pair_me')
  const them = alias(profiles, 'dating_pair_them')
  return sql`(${ref(a)} <> ${ref(b)} and ${datingEligible(a)} and ${datingEligible(b)} and ${notBlocked(a, b)}
    and exists (select 1 from ${datingProfiles} as ${mine}, ${datingProfiles} as ${theirs}, ${profiles} as ${me}, ${profiles} as ${them}
      where ${mine.userId} = ${ref(a)} and ${me.userId} = ${ref(a)} and ${theirs.userId} = ${ref(b)} and ${them.userId} = ${ref(b)}
      and ${mine.enabled} and ${theirs.enabled}
      and (${mine.targetsAnyone} or ${theirs.gender} = any(${mine.targetGenders}))
      and (${theirs.targetsAnyone} or ${mine.gender} = any(${theirs.targetGenders}))
      and ${ageOf(them.birthdate)} between ${mine.ageMin} and ${mine.ageMax}
      and ${ageOf(me.birthdate)} between ${theirs.ageMin} and ${theirs.ageMax}
      and ${withinMiles(searchPoint('dating', a), searchPoint('dating', b), sql`least(${mine.radiusMiles}, ${theirs.radiusMiles})`)}))`
}

export const isDatingEligible = (db: Queryable, userId: string) => holds(db, datingEligible(userId))
export const isDatingPairAllowed = (db: Queryable, a: string, b: string) => holds(db, datingPairAllowed(a, b))
