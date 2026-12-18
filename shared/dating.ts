import { z } from 'zod'
import { RevisionSchema, UuidSchema } from './api.js'
import { SearchAreaSchema, orderedAges, searchBounds } from './friends-search-preferences.js'
import { ProfileFactsSchema, profileLanguageKey } from './profile-details.js'

// Exact owner labels, including legacy/custom text. No trim/case rewrite or
// automatic mapping of a custom gender to binary/Other matching categories.
const label = ProfileFactsSchema.shape.education.refine(value => value === '' || profileLanguageKey(value).length > 0, 'Use a nonblank identity label.')
const target = label.refine(value => value !== '', 'Choose a target.')
const profileShape = z.object({
  gender: label, sexuality: label,
  intent: z.enum(['', 'Long-term relationship', 'Long-term, open to short', 'Short-term, open to long', 'Something casual', 'Still figuring it out']),
  style: z.enum(['', 'Monogamy', 'Non-monogamy', 'Exploring my relationship style']),
  heightInches: z.number().int().min(24).max(107).nullable(),
  // Whether a card may show each of these. Intent and style are always shown.
  visibility: z.object({ gender: z.boolean(), sexuality: z.boolean(), height: z.boolean() }).strict(),
  clarifiedTargets: z.array(target).max(4).refine(values => new Set(values).size === values.length, 'Choose unique exact targets.'),
}).strict()
export type DatingProfile = z.infer<typeof profileShape>
export function emptyDatingProfile(): DatingProfile {
  return { gender: '', sexuality: '', intent: '', style: '', heightInches: null, visibility: { gender: false, sexuality: false, height: false }, clarifiedTargets: [] }
}
// Exact supported labels only: never infer gender from pronouns or custom text.
// Nonbinary/custom identities and unclear sexuality labels require clarification.
// "all" is an internal automatic result, not a stored clarification or gender.
export function automaticDatingTargets(value: Pick<DatingProfile, 'gender' | 'sexuality'>): string[] | 'all' | null {
  if (!['Man', 'Woman'].includes(value.gender)) return null
  if (['Straight', 'Heterosexual'].includes(value.sexuality)) return [value.gender === 'Man' ? 'Woman' : 'Man']
  if (['Gay', 'Lesbian', 'Homosexual'].includes(value.sexuality)) return [value.gender]
  if (['Bisexual', 'Pansexual'].includes(value.sexuality)) return 'all'
  return null
}
export function datingTargets(value: Pick<DatingProfile, 'gender' | 'sexuality' | 'clarifiedTargets'>): string[] | 'all' | null {
  if (!value.gender || !value.sexuality) return null
  return automaticDatingTargets(value) ?? (value.clarifiedTargets.length ? value.clarifiedTargets : null)
}
export function datingNeedsClarification(value: Pick<DatingProfile, 'gender' | 'sexuality'>) {
  return !!(value.gender && value.sexuality) && automaticDatingTargets(value) === null
}
export function validDatingTransition(previous: Pick<DatingProfile, 'gender' | 'sexuality'> | null, next: Pick<DatingProfile, 'gender' | 'sexuality' | 'clarifiedTargets'>) {
  // No stale clarification exists before any identity, including saved empty
  // drafts. A partial identity counts as established: completing/changing its
  // labels still requires a cleared array, then a fresh confirmation save.
  if (!previous || (previous.gender === '' && previous.sexuality === '')) return true
  return (previous.gender === next.gender && previous.sexuality === next.sexuality) || next.clarifiedTargets.length === 0
}
/** Whether the details say everything Dating needs, including who their owner wants to meet. */
export function completeDatingProfile(value: Record<'gender' | 'sexuality' | 'intent' | 'style', string> & Pick<DatingProfile, 'clarifiedTargets'>) {
  return !!(value.gender && value.sexuality && value.intent && value.style && datingTargets(value))
}
export const DatingProfileSchema = profileShape
  .refine(value => value.clarifiedTargets.length === 0 || (!!value.gender && !!value.sexuality), 'Complete your own identity before selecting partner targets.')
function calendar(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]! ? [year, month, day] : null
}
// Explicit instant -> approved campus date, independent of the host timezone.
export function datingCampusDate(instant: Date): string | null {
  if (!Number.isFinite(instant.getTime()) || instant.getUTCFullYear() < 1 || instant.getUTCFullYear() > 9999) return null
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', era: 'short' }).formatToParts(instant)
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? ''
  const date = `${value('year').padStart(4, '0')}-${value('month')}-${value('day')}`
  return value('era') === 'AD' && calendar(date) ? date : null
}
// Fixed campus calendar date, not Date.now() or caller-supplied authoritative DOB.
// Feb 29 birthdays reach the boundary on March 1 in a nonleap year.
export function adultOn(birthdate: unknown, asOf: string) {
  const birth = calendar(birthdate), today = calendar(asOf)
  if (!birth || !today) return false
  const years = today[0] - birth[0] - (today[1] < birth[1] || (today[1] === birth[1] && today[2] < birth[2]) ? 1 : 0)
  return years >= 18
}

/** Who a Dating search looks for, and the area it searches around. */
export const DatingSearchSchema = z.object({ ...searchBounds, searchArea: SearchAreaSchema.nullable() })

/**
 * The signed-in user's Dating preferences: their details, their search, and `enabled`, their
 * choice to take part. Before the first save the details are empty, there is no search and
 * the revision is 0.
 */
export const DatingPreferencesSchema = z.object({
  revision: RevisionSchema,
  enabled: z.boolean(),
  profile: profileShape,
  search: DatingSearchSchema.nullable(),
})

/**
 * Saves the whole of the details and the search. `searchLocationId` names a search area the
 * user chose for Dating, or is null for none. Saving never changes `enabled`.
 */
export const SaveDatingPreferencesSchema = z.object({
  expectedRevision: RevisionSchema,
  profile: DatingProfileSchema,
  search: z.object({ ...searchBounds, searchLocationId: UuidSchema.nullable() }).strict()
    .refine(orderedAges, 'Minimum age must not exceed maximum age.').nullable(),
}).strict()

export type DatingSearch = z.infer<typeof DatingSearchSchema>
export type DatingPreferences = z.infer<typeof DatingPreferencesSchema>
export type SaveDatingPreferences = z.infer<typeof SaveDatingPreferencesSchema>
