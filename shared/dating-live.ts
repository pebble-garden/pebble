import { z } from 'zod'
import { RevisionSchema } from './api.js'
import { DiscoveryCardSchema, recommendationsRequestSchema } from './discovery-details.js'

/**
 * Whether the signed-in user takes part in Dating, and what is missing when they do not:
 *
 * - `age`: Dating is for adults;
 * - `discovery_off`: they switched off being discoverable, or Dating discovery;
 * - `profile`: their Dating details are incomplete;
 * - `preferences`: no saved search with a search area;
 * - `location`: their search area has expired or may no longer be used;
 * - `unavailable`: something else is missing, such as a photo or an interest;
 * - `paused`: everything is in place and they have not switched Dating on.
 *
 * `eligible` is everything but their own choice, `enabled`. `revision` is the revision of
 * their Dating preferences, which switching Dating on or off expects.
 */
export const DatingStatusSchema = z.object({
  eligible: z.boolean(),
  enabled: z.boolean(),
  reason: z.enum(['age', 'discovery_off', 'profile', 'preferences', 'location', 'unavailable', 'paused']).nullable(),
  profileReady: z.boolean(),
  areaReady: z.boolean(),
  revision: RevisionSchema,
})

/** Switches taking part in Dating on or off. */
export const SetDatingEnabledSchema = z.object({ expectedRevision: RevisionSchema, enabled: z.boolean() }).strict()

/**
 * What Dating shows of a person it recommends. Gender, sexuality and height are null unless
 * their owner chose to show them.
 */
export const DatingCardSchema = DiscoveryCardSchema.extend({
  intent: z.string(),
  style: z.string(),
  gender: z.string().nullable(),
  sexuality: z.string().nullable(),
  heightInches: z.number().int().nullable(),
})

export const DatingRecommendationsRequestSchema = recommendationsRequestSchema(50)

/** The next people Dating shows, best first. */
export const DatingRecommendationsSchema = z.object({
  candidates: z.array(DatingCardSchema),
  algorithmVersion: z.literal('dating-rules-v1'),
})

export type DatingStatus = z.infer<typeof DatingStatusSchema>
export type SetDatingEnabled = z.infer<typeof SetDatingEnabledSchema>
export type DatingCard = z.infer<typeof DatingCardSchema>
export type DatingRecommendationsRequest = z.infer<typeof DatingRecommendationsRequestSchema>
export type DatingRecommendations = z.infer<typeof DatingRecommendationsSchema>
