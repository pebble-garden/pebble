import { z } from 'zod'
import { DateSchema } from './api.js'
import { DisplayNameSchema, ProfileSchema, UsernameSchema } from './profile.js'

// The legacy account-settings document, still read by the detailed notification settings.
export const AccountSettingsSchema = z.object({ notifications: z.boolean(), availability: z.boolean(), discoverable: z.boolean(), location: z.boolean() }).strict()

/**
 * `GET /api/account`, and what onboarding answers. `profile` is null until onboarding's first
 * save, and `onboarded` is true once the profile has a birthdate: the app opens then.
 */
export const AccountSummarySchema = z.object({ onboarded: z.boolean(), profile: ProfileSchema.nullable() })

/** `POST /api/account/onboarding`: what the app asks for before it opens. */
export const OnboardingSchema = z.object({ username: UsernameSchema, displayName: DisplayNameSchema, birthdate: DateSchema }).strict()

/** `DELETE /api/account`: the word the user typed to confirm. */
export const DeleteAccountSchema = z.object({ confirm: z.literal('DELETE') }).strict()

export type AccountSummary = z.infer<typeof AccountSummarySchema>
export type Onboarding = z.infer<typeof OnboardingSchema>
