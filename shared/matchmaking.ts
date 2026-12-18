import { z } from 'zod'

const label = z.string().trim().min(1).max(120)
const safeUrl = z.string().url().max(2048).refine(value => {
  try {
    const parts = /^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]{1,5}))?(?:[/?#][^\s]*)?$/i.exec(value)
    return Boolean(parts && /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(parts[1]!.split('.').at(-1) ?? '') && (!parts[2] || Number(parts[2]) <= 65535) && new URL(value).protocol === 'https:')
  }
  catch { return false }
})
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$|^24:00:00$/)
export const AvailabilitySchema = z.object({ dow: z.number().int().min(0).max(6), start_time: time, end_time: time }).strict()
  .refine(value => value.start_time < value.end_time, 'Start must precede end on the same day.')
export const MatchingProfileSchema = z.object({
  username: z.string().trim().min(1).max(80), display_name: label,
  bio: z.string().max(1000).nullable(),
  birthdate: z.iso.date().nullable(), location_city: z.string().trim().max(120).nullable(),
  avatar_url: safeUrl.nullable(), interests: z.array(label).max(30),
  availability: z.array(AvailabilitySchema).max(56),
}).strict().refine(value => new Set(value.interests).size === value.interests.length, 'Duplicate interests.')
  .refine(value => value.availability.every((a, i) => value.availability.every((b, j) => i === j || a.dow !== b.dow || a.end_time <= b.start_time || b.end_time <= a.start_time)), 'Availability windows must not overlap.')
export type MatchingProfile = z.infer<typeof MatchingProfileSchema>
export const ProfileResponseSchema = z.object({ profile: MatchingProfileSchema.nullable() }).strict()
export const SavedProfileResponseSchema = z.object({ profile: MatchingProfileSchema }).strict()
export const MatchingErrorSchema = z.object({ code: z.enum(['auth', 'invalid', 'unavailable', 'provider', 'malformed']), error: z.string().max(160) }).strict()
