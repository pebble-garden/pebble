import { z } from 'zod'
import { DateSchema, pageSchema, TimestampSchema, UuidSchema } from './api.js'

const CountSchema = z.number().int().nonnegative()

/** How many days an activity series covers. Days are UTC; the last entry is today. */
export const USAGE_SERIES_DAYS = 30

/**
 * `GET /api/usage/summary`: totals over everyone, readable without signing in. Nothing in it
 * describes one person. `series` runs oldest day first.
 */
export const UsageSummarySchema = z.object({
  generatedAt: TimestampSchema,
  // People who have a profile.
  totalUsers: CountSchema,
  // People whose app reported being open in the last two minutes.
  onlineNow: CountSchema,
  // People with any time in the app today, in the last 7 days and in the last 30, today included.
  activeToday: CountSchema,
  active7d: CountSchema,
  active30d: CountSchema,
  minutesTotal: CountSchema,
  profileOpensTotal: CountSchema,
  messagesTotal: CountSchema,
  messages24h: CountSchema,
  messages7d: CountSchema,
  series: z.array(z.object({
    day: DateSchema,
    activeUsers: CountSchema,
    minutes: CountSchema,
    profileOpens: CountSchema,
  })).length(USAGE_SERIES_DAYS),
})

/**
 * `GET /api/usage`: the signed-in user's own activity. `lastSeenAt` is null until their app
 * has reported being open. `series` runs oldest day first.
 */
export const MyUsageSchema = z.object({
  minutesUsed: CountSchema,
  daysActive: CountSchema,
  profileOpens: CountSchema,
  messagesSent: CountSchema,
  messagesReceived: CountSchema,
  lastSeenAt: TimestampSchema.nullable(),
  series: z.array(z.object({
    day: DateSchema,
    minutes: CountSchema,
    profileOpens: CountSchema,
  })).length(USAGE_SERIES_DAYS),
})

/** One person's activity as a dashboard admin sees it. */
export const UsageUserSchema = z.object({
  id: UuidSchema,
  username: z.string(),
  displayName: z.string(),
  joinedAt: TimestampSchema,
  lastSeenAt: TimestampSchema.nullable(),
  online: z.boolean(),
  minutesUsed: CountSchema,
  daysActive: CountSchema,
  profileOpens: CountSchema,
  messagesSent: CountSchema,
  messagesReceived: CountSchema,
  // Whether `GET /api/usage/admin/users/:userId/photo` has a photo to serve.
  hasPhoto: z.boolean(),
})

/** `GET /api/usage/admin/users`: everyone who has a profile, a page at a time. */
export const UsageUsersSchema = pageSchema(UsageUserSchema)

export type UsageSummary = z.infer<typeof UsageSummarySchema>
export type MyUsage = z.infer<typeof MyUsageSchema>
export type UsageUser = z.infer<typeof UsageUserSchema>
