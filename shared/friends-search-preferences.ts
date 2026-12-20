import { z } from 'zod'
import { RevisionSchema, UuidSchema } from './api.js'
import { ProfileFactsSchema, profileLanguageKey } from './profile-details.js'

/** A label its owner wrote: at most 120 characters and not blank. Saved exactly as written. */
export const FriendsLabelSchema = ProfileFactsSchema.shape.education.refine(value => profileLanguageKey(value).length > 0, 'Enter a nonblank label.')

/**
 * The search area a person's Friends or Dating preferences point at. Only its owner ever sees
 * it. `usable` turns false when the area has expired or may no longer be used; the person is
 * then shown to nobody in that mode until they choose an area again.
 */
export const SearchAreaSchema = z.object({ id: UuidSchema, areaLabel: z.string(), usable: z.boolean() })

/** Who a search looks for: an age range, and how many miles around the search area. */
export const searchBounds = {
  ageMin: z.number().int().min(18).max(99),
  ageMax: z.number().int().min(18).max(99),
  radiusMiles: z.number().int().min(1).max(100),
}
export const orderedAges = (value: { ageMin: number, ageMax: number }) => value.ageMin <= value.ageMax

export const FriendsPreferencesSchema = z.object({
  ...searchBounds,
  goals: z.array(z.string()),
  searchArea: SearchAreaSchema.nullable(),
})

/** The signed-in user's Friends preferences: null at revision 0, before the first save. */
export const FriendsSearchPreferencesSchema = z.object({ revision: RevisionSchema, preferences: FriendsPreferencesSchema.nullable() })

/**
 * Saves the whole of the Friends preferences. `searchLocationId` names a search area the user
 * chose for Friends, or is null for none. Saving never starts Friends discovery.
 */
export const SaveFriendsSearchPreferencesSchema = z.object({
  expectedRevision: RevisionSchema,
  ...searchBounds,
  goals: z.array(FriendsLabelSchema).max(20).refine(values => new Set(values).size === values.length, 'Choose unique exact goal labels.'),
  searchLocationId: UuidSchema.nullable(),
}).strict().refine(orderedAges, 'Minimum age must not exceed maximum age.')

export type SearchArea = z.infer<typeof SearchAreaSchema>
export type FriendsPreferences = z.infer<typeof FriendsPreferencesSchema>
export type FriendsSearchPreferences = z.infer<typeof FriendsSearchPreferencesSchema>
export type SaveFriendsSearchPreferences = z.infer<typeof SaveFriendsSearchPreferencesSchema>
