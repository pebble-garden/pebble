import { z } from 'zod'
import { DateSchema, UuidSchema } from './api.js'
import { interestLabelLimit, interestLimit, interestSelectionProblem } from './interests.js'
import { PhotoSchema } from './photos.js'
import { ProfilePromptSchema } from './profile-prompts.js'
import { storedText } from './text.js'

/** Text saved without the spaces around it, of `min` to `max` characters. */
const trimmed = (min: number, max: number) => z.string().trim().pipe(storedText(max).min(min))

/** The name people see. */
export const DisplayNameSchema = trimmed(1, 120)

/**
 * A username as a request may carry it. A new or changed name is then held to the rule in
 * `username.ts`; one that is sent back unchanged is kept as it is, whatever it looks like.
 */
export const UsernameSchema = trimmed(1, 80)

const interests = z.array(trimmed(1, interestLabelLimit)).max(interestLimit).superRefine((labels, context) => {
  const problem = interestSelectionProblem(labels, false)
  if (problem) context.addIssue({ code: 'custom', message: problem })
})

/** A user's own profile: what `GET /api/account` holds and every save of it answers. */
export const ProfileSchema = z.object({
  username: z.string(),
  displayName: z.string(),
  bio: z.string().nullable(),
  // Null only on a profile begun before a birthday was asked for.
  birthdate: DateSchema.nullable(),
  city: z.string().nullable(),
  // In the order they were added.
  interests: z.array(z.string()),
})

/**
 * `PUT /api/profile`: everything a user may change about their profile, saved together. The
 * birthdate is not among it: onboarding sets it once. An empty bio or city is saved as none.
 */
export const SaveProfileSchema = z.object({
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  bio: storedText(1000).nullable().transform(value => value || null),
  city: trimmed(0, 120).nullable().transform(value => value || null),
  interests,
}).strict()

/** The two places a profile is shown in, each with its own choice of details and prompts. */
export const ProfileModeSchema = z.enum(['friends', 'dating'])

/** The query of `GET /api/profiles/:userId`. */
export const ProfileViewQuerySchema = z.object({ mode: ProfileModeSchema }).strict()

/**
 * What a viewer may see of another person's profile in one mode: the body of
 * `GET /api/profiles/:userId`, and what a discovery card shows beyond the person's name.
 */
export const ProfileViewSchema = z.object({
  id: UuidSchema,
  displayName: z.string(),
  // Whole years on today's campus date. Null when the profile has no birthdate.
  age: z.number().int().nullable(),
  city: z.string().nullable(),
  // In Dating, the bio written for Dating when there is one.
  bio: z.string().nullable(),
  // In the owner's order: the ones they ranked, then the rest as added.
  interests: z.array(z.string()),
  // The interest the owner put first. Null when they ranked none.
  topInterest: z.string().nullable(),
  // Each is null or empty unless its owner shows it, and shows it in this mode.
  details: z.object({ education: z.string().nullable(), occupation: z.string().nullable(), languages: z.array(z.string()) }),
  // The answers shown in this mode, in the owner's order.
  prompts: z.array(ProfilePromptSchema),
  // The Garden item on show, for as long as its owner has it placed.
  gardenItem: z.string().nullable(),
  // In order; the first is the primary photo.
  photos: z.array(PhotoSchema),
})

export type Profile = z.infer<typeof ProfileSchema>
export type SaveProfile = z.infer<typeof SaveProfileSchema>
export type ProfileMode = z.infer<typeof ProfileModeSchema>
export type ProfileView = z.infer<typeof ProfileViewSchema>
