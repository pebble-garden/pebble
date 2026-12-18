import { sql, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { orderInterests } from '../../../shared/profile-customization.js'
import { promptsForMode, type ProfilePrompt } from '../../../shared/profile-prompts.js'
import type { Queryable } from '../db/index.js'
import { photos } from '../photos/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../profile/schema.js'
import { ageOf } from '../rules/age.js'
import { photoAudience } from '../rules/audience.js'
import { datingPairAllowed } from '../rules/dating.js'
import { friendsPairAllowed } from '../rules/friends.js'
import type { DiscoveryMode } from '../rules/location.js'

/** What a card shows of a person besides their name and primary photo. */
export interface CardDetails {
  age: number | null
  city: string | null
  bio: string | null
  /** In the order their owner put them. */
  interests: string[]
  /** Each is null or empty unless its owner shows it in the mode. */
  details: { education: string | null, occupation: string | null, languages: string[] }
  prompts: Pick<ProfilePrompt, 'id' | 'answer'>[]
  /** Every photo the viewer may load, the primary one first. */
  photoIds: string[]
}

/**
 * Says what a card may show of each of the given people to a viewer in a mode. Someone the
 * viewer may be shown nothing of is left out of the answer. Discovery takes this as a
 * dependency: what a profile shows to whom is the profile module's to decide.
 */
export type CardContent = (db: Queryable, viewerId: string, mode: DiscoveryMode, userIds: readonly string[]) => Promise<Map<string, CardDetails>>

type ContentRow = {
  id: string
  age: number | null
  city: string | null
  bio: string | null
  interests: string[]
  interest_order: string[]
  education: string | null
  occupation: string | null
  languages: string[] | null
  prompts: ProfilePrompt[]
  photo_ids: string[]
}

const pairAllowed = { friends: friendsPairAllowed, dating: datingPairAllowed }

/**
 * Card content read straight from the profile tables, for the people the mode may show the
 * viewer: age, city, the bio (Dating's own when one is set), interests with the chosen ones
 * first, each detail its owner shows in this mode, the prompts for this mode and the photos.
 */
export const profileCardContent: CardContent = async (db, viewerId, mode, userIds) => {
  if (userIds.length === 0) return new Map()
  const p = alias(profiles, 'card_profile')
  const d = alias(profileDetails, 'card_details')
  const c = alias(profileCustomizations, 'card_customization')
  const i = alias(profileInterests, 'card_interest')
  const ph = alias(photos, 'card_photo')
  const shown = (audience: SQLWrapper) => sql`coalesce(${audience}, 'both') in ('both', ${mode})`
  const { rows } = await db.execute<ContentRow>(sql`
    select ${p.userId} as id, ${ageOf(p.birthdate)} as age, ${p.city} as city,
      ${mode === 'dating' ? sql`coalesce(${c.datingBio}, ${p.bio})` : sql`${p.bio}`} as bio,
      (select coalesce(array_agg(${i.label} order by ${i.label} collate "C"), '{}') from ${profileInterests} as ${i} where ${i.userId} = ${p.userId}) as interests,
      coalesce(${c.interestOrder}, '{}') as interest_order,
      case when ${d.showEducation} and ${d.education} <> '' and ${shown(c.educationAudience)} then ${d.education} end as education,
      case when ${d.showOccupation} and ${d.occupation} <> '' and ${shown(c.occupationAudience)} then ${d.occupation} end as occupation,
      case when ${d.showLanguages} and ${shown(c.languagesAudience)} then ${d.languages} end as languages,
      coalesce(${c.prompts}, '[]'::jsonb) as prompts,
      (select coalesce(array_agg(${ph.id} order by ${ph.position}), '{}') from ${photos} as ${ph} where ${ph.userId} = ${p.userId} and ${photoAudience(viewerId, p.userId)}) as photo_ids
    from ${profiles} as ${p}
    left join ${profileDetails} as ${d} on ${d.userId} = ${p.userId}
    left join ${profileCustomizations} as ${c} on ${c.userId} = ${p.userId}
    where ${p.userId} = any(${sql.param(userIds)}::uuid[]) and ${pairAllowed[mode](viewerId, p.userId)}`)
  return new Map(rows.map(row => [row.id, {
    age: row.age,
    city: row.city,
    bio: row.bio,
    interests: orderInterests(row.interests, row.interest_order),
    details: { education: row.education, occupation: row.occupation, languages: row.languages ?? [] },
    prompts: promptsForMode(row.prompts, mode).map(({ id, answer }) => ({ id, answer })),
    photoIds: row.photo_ids,
  }]))
}
