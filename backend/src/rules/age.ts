import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { adultOn, datingCampusDate } from '../../../shared/dating.js'
import type { Queryable } from '../db/index.js'
import { profiles } from '../profile/schema.js'
import { holds, ref, type UserRef } from './sql.js'

// Pebble is for people aged 18 or over. Age is counted in whole years on today's date on campus
// (America/New_York), the same for everyone wherever they or the server are. Someone born on
// 29 February has their birthday on 1 March in a year without one.

/** Today's date on campus. */
export const campusToday = sql`(now() at time zone 'America/New_York')::date`

/** Age today in whole years, from a `date` column or expression; null when there is none. */
export const ageOf = (birthdate: SQLWrapper): SQL<number | null> =>
  sql`extract(year from age(${campusToday}, ${birthdate}))::int`

/** Whether a birthdate makes its owner an adult today. No birthdate is not an adult. */
export const adult = (birthdate: SQLWrapper): SQL<boolean> => sql`coalesce(${ageOf(birthdate)} >= 18, false)`

/** Whether the user has a profile with an adult's birthdate. */
export function userIsAdult(user: UserRef): SQL<boolean> {
  const p = alias(profiles, 'adult_profile')
  return sql`exists (select 1 from ${profiles} as ${p} where ${p.userId} = ${ref(user)} and ${adult(p.birthdate)})`
}

export const isAdult = (db: Queryable, userId: string) => holds(db, userIsAdult(userId))

/**
 * The same rule for a birthdate that is not stored yet, such as the one onboarding receives:
 * `YYYY-MM-DD`, judged on the campus date of `now`.
 */
export function isAdultBirthdate(birthdate: string, now = new Date()) {
  const today = datingCampusDate(now)
  return today !== null && adultOn(birthdate, today)
}
