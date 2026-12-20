import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { users } from '../auth/schema.js'
import { datingProfiles } from '../dating/schema.js'
import type { Queryable } from '../db/index.js'
import { friendsPreferences } from '../friends/schema.js'
import { photos } from '../photos/schema.js'
import { profileInterests, profiles } from '../profile/schema.js'
import { settings } from '../settings/schema.js'
import { adult } from './age.js'
import { holds, ref, type UserRef } from './sql.js'

// What it takes for a person to be shown to others at all, before Friends and Dating add their
// own conditions (`rules/friends.ts`, `rules/dating.ts`). A user who has saved no settings has
// the defaults: discoverable, and in both Friends and Dating discovery.

/** Whether the user has finished onboarding: a profile with a birthdate. */
export function onboarded(user: UserRef): SQL<boolean> {
  const p = alias(profiles, 'onboarded_profile')
  return sql`exists (select 1 from ${profiles} as ${p} where ${p.userId} = ${ref(user)} and ${p.birthdate} is not null)`
}

/** Whether the user's account exists and is not banned right now. */
export function inGoodStanding(user: UserRef): SQL<boolean> {
  const u = alias(users, 'standing_user')
  return sql`exists (select 1 from ${users} as ${u} where ${u.id} = ${ref(user)} and (${u.bannedUntil} is null or ${u.bannedUntil} <= now()))`
}

function settingOn(user: UserRef, column: 'discoverable' | 'friendsDiscovery' | 'datingDiscovery'): SQL<boolean> {
  const s = alias(settings, 'discovery_settings')
  return sql`not exists (select 1 from ${settings} as ${s} where ${s.userId} = ${ref(user)} and not ${s[column]})`
}

/** Whether the user has left Friends discovery switched on. */
export const friendsDiscoveryOn = (user: UserRef) => settingOn(user, 'friendsDiscovery')

/** Whether the user has left Dating discovery switched on. */
export const datingDiscoveryOn = (user: UserRef) => settingOn(user, 'datingDiscovery')

/**
 * Admission to discovery of any kind: an adult with a profile, not banned, who has not switched
 * `discoverable` off.
 */
export function discoveryAllowed(user: UserRef): SQL<boolean> {
  const p = alias(profiles, 'admitted_profile')
  return sql`(exists (select 1 from ${profiles} as ${p} where ${p.userId} = ${ref(user)} and ${adult(p.birthdate)})
    and ${inGoodStanding(user)} and ${settingOn(user, 'discoverable')})`
}

/** Whether the profile has enough on it to be shown: at least one interest and one photo. */
export function profileReady(user: UserRef): SQL<boolean> {
  const i = alias(profileInterests, 'ready_interest')
  const ph = alias(photos, 'ready_photo')
  return sql`(exists (select 1 from ${profileInterests} as ${i} where ${i.userId} = ${ref(user)}) and exists (select 1 from ${photos} as ${ph} where ${ph.userId} = ${ref(user)}))`
}

/**
 * Whether the user takes part in discovery in at least one mode: admitted, with a ready profile,
 * and either started in Friends or enabled in Dating with that mode's switch on. Both users
 * must be discoverable for a pending request between them to be shown or accepted.
 */
export function discoverable(user: UserRef): SQL<boolean> {
  const f = alias(friendsPreferences, 'discoverable_friends')
  const d = alias(datingProfiles, 'discoverable_dating')
  return sql`(${discoveryAllowed(user)} and ${profileReady(user)} and (
    (${friendsDiscoveryOn(user)} and exists (select 1 from ${friendsPreferences} as ${f} where ${f.userId} = ${ref(user)} and ${f.setupStarted}))
    or (${datingDiscoveryOn(user)} and exists (select 1 from ${datingProfiles} as ${d} where ${d.userId} = ${ref(user)} and ${d.enabled}))))`
}

export const isOnboarded = (db: Queryable, userId: string) => holds(db, onboarded(userId))
export const isDiscoveryAllowed = (db: Queryable, userId: string) => holds(db, discoveryAllowed(userId))
export const isProfileReady = (db: Queryable, userId: string) => holds(db, profileReady(userId))
export const isDiscoverable = (db: Queryable, userId: string) => holds(db, discoverable(userId))
