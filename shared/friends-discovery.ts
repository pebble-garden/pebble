import { z } from 'zod'
import { DiscoveryCardSchema, recommendationsRequestSchema } from './discovery-details.js'

/**
 * Whether the signed-in user takes part in Friends, and what is missing when they do not:
 *
 * - `profile`: onboarding is unfinished, or the profile has no interest or no photo;
 * - `age`: Friends is for people aged 18 to 99;
 * - `discovery_off`: they switched off being discoverable, or Friends discovery;
 * - `preferences`: no Friends preferences with a search area, or Friends not started;
 * - `location`: their search area has expired or may no longer be used.
 *
 * `profileReady` and `areaReady` say whether the two things setup asks for are in place.
 */
export const FriendsStatusSchema = z.object({
  eligible: z.boolean(),
  reason: z.enum(['profile', 'age', 'discovery_off', 'preferences', 'location']).nullable(),
  profileReady: z.boolean(),
  areaReady: z.boolean(),
})

export const FriendsRecommendationsRequestSchema = recommendationsRequestSchema(200)

/** The next people Friends shows, best first. */
export const FriendsRecommendationsSchema = z.object({
  candidates: z.array(DiscoveryCardSchema),
  algorithmVersion: z.literal('friends-rules-v1'),
})

export type FriendsStatus = z.infer<typeof FriendsStatusSchema>
export type FriendsRecommendationsRequest = z.infer<typeof FriendsRecommendationsRequestSchema>
export type FriendsRecommendations = z.infer<typeof FriendsRecommendationsSchema>
