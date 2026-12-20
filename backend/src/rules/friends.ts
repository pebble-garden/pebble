import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Queryable } from '../db/index.js'
import { friendsPreferences } from '../friends/schema.js'
import { profiles } from '../profile/schema.js'
import { ageOf } from './age.js'
import { notBlocked } from './blocks.js'
import { discoveryAllowed, friendsDiscoveryOn, profileReady } from './discovery.js'
import { withinMiles } from './distance.js'
import { hasSearchArea, searchPoint } from './location.js'
import { holds, ref, type UserRef } from './sql.js'

/**
 * Whether the user takes part in Friends: admitted to discovery with Friends discovery on, a
 * ready profile, Friends started, aged 18 to 99 and a usable Friends search area.
 */
export function friendsEligible(user: UserRef): SQL<boolean> {
  const f = alias(friendsPreferences, 'eligible_friends')
  const p = alias(profiles, 'eligible_friends_profile')
  return sql`(${discoveryAllowed(user)} and ${friendsDiscoveryOn(user)} and ${profileReady(user)}
    and exists (select 1 from ${friendsPreferences} as ${f} where ${f.userId} = ${ref(user)} and ${f.setupStarted})
    and exists (select 1 from ${profiles} as ${p} where ${p.userId} = ${ref(user)} and ${ageOf(p.birthdate)} between 18 and 99)
    and ${hasSearchArea('friends', user)})`
}

/**
 * Whether Friends may show two people to each other and let one request the other: both take
 * part, neither has blocked the other, each is within the other's age range, and their search
 * areas are no further apart than the smaller of their two radii.
 */
export function friendsPairAllowed(a: UserRef, b: UserRef): SQL<boolean> {
  const mine = alias(friendsPreferences, 'friends_pair_mine')
  const theirs = alias(friendsPreferences, 'friends_pair_theirs')
  const me = alias(profiles, 'friends_pair_me')
  const them = alias(profiles, 'friends_pair_them')
  return sql`(${ref(a)} <> ${ref(b)} and ${friendsEligible(a)} and ${friendsEligible(b)} and ${notBlocked(a, b)}
    and exists (select 1 from ${friendsPreferences} as ${mine}, ${friendsPreferences} as ${theirs}, ${profiles} as ${me}, ${profiles} as ${them}
      where ${mine.userId} = ${ref(a)} and ${me.userId} = ${ref(a)} and ${theirs.userId} = ${ref(b)} and ${them.userId} = ${ref(b)}
      and ${ageOf(them.birthdate)} between ${mine.ageMin} and ${mine.ageMax}
      and ${ageOf(me.birthdate)} between ${theirs.ageMin} and ${theirs.ageMax}
      and ${withinMiles(searchPoint('friends', a), searchPoint('friends', b), sql`least(${mine.radiusMiles}, ${theirs.radiusMiles})`)}))`
}

export const isFriendsEligible = (db: Queryable, userId: string) => holds(db, friendsEligible(userId))
export const isFriendsPairAllowed = (db: Queryable, a: string, b: string) => holds(db, friendsPairAllowed(a, b))
