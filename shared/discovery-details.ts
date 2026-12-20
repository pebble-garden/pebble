import { z } from 'zod'
import { PersonSchema, UuidSchema } from './api.js'
import { ProfilePromptSchema } from './profile-prompts.js'

/**
 * When the viewer and the person on a card are both free: a weekday and a part of the day, in
 * the viewer's time zone. Never a date or an exact time.
 */
export const SharedAvailabilitySchema = z.object({
  // 0 is Sunday.
  dayOfWeek: z.number().int().min(0).max(6),
  period: z.enum(['late night', 'morning', 'afternoon', 'evening']),
  timeZone: z.string().min(1).max(100),
})

/** What Friends or Dating shows of a person it recommends. */
export const DiscoveryCardSchema = PersonSchema.extend({
  age: z.number().int().nullable(),
  city: z.string().nullable(),
  bio: z.string().nullable(),
  // In the order their owner put them.
  interests: z.array(z.string()),
  // Each is null or empty unless its owner shows it in this mode.
  details: z.object({ education: z.string().nullable(), occupation: z.string().nullable(), languages: z.array(z.string()) }),
  prompts: z.array(z.object({ id: ProfilePromptSchema.shape.id, answer: z.string() })),
  // Every photo the viewer may load, the primary one first.
  photoIds: z.array(UuidSchema),
  // From the viewer's search area to the person's, rounded up to a whole mile.
  areaDistanceMiles: z.number().int().nonnegative(),
  sharedAvailability: SharedAvailabilitySchema.nullable(),
})

/** Asks for the next cards. `excludedIds` are the people the client has already shown. */
export const recommendationsRequestSchema = (maxExcluded: number) => z.object({
  excludedIds: z.array(UuidSchema).max(maxExcluded).refine(ids => new Set(ids).size === ids.length, 'List each person once.'),
  limit: z.number().int().min(1).max(10).default(10),
}).strict()

export type SharedAvailability = z.infer<typeof SharedAvailabilitySchema>
export type DiscoveryCard = z.infer<typeof DiscoveryCardSchema>
