import { z } from 'zod'
import { DateSchema, RequestIdSchema, RevisionSchema, TimestampSchema } from './api.js'

/** The most Pebbles a Garden can hold. */
export const GARDEN_MAX_BALANCE = 1_000_000

/** A place on the island, in the pixels of its 1448 by 1086 artwork. */
export const GardenPositionSchema = z.object({ x: z.number().min(0).max(1448), y: z.number().min(0).max(1086) }).strict()

/** A catalog item, or `pebble` for the Pebble itself, which can only be moved. */
const ItemIdSchema = z.string().min(1).max(40)

const command = <Action extends string, Fields extends z.ZodRawShape>(action: Action, fields: Fields) =>
  z.object({ requestId: RequestIdSchema, expectedRevision: RevisionSchema, action: z.literal(action), ...fields }).strict()

/**
 * `POST /api/garden/commands`: one change to the Garden. The server decides every amount, the
 * peer a social reward is for and which geode opens; a command only names what to do.
 */
export const GardenCommandSchema = z.discriminatedUnion('action', [
  command('check-in', {}),
  command('profile-reward', {}),
  command('connection-reward', {}),
  command('keep-in-touch', {}),
  command('build', { itemId: ItemIdSchema }),
  command('remove', { itemId: ItemIdSchema }),
  command('move', { itemId: ItemIdSchema, position: GardenPositionSchema }),
  command('geode', {}),
  command('reset', {}),
  command('undo', {}),
])

/** What can be collected now, and what already was. Days and weeks are UTC; a week starts on Monday. */
export const GardenRewardsSchema = z.object({
  day: DateSchema,
  /** When the next daily check-in opens. */
  nextCheckIn: TimestampSchema,
  checkedIn: z.boolean(),
  weekStart: DateSchema,
  /** The days of this week with a check-in, oldest first. The fifth pays the weekly bonus. */
  checkInDays: z.array(DateSchema).max(7),
  weeklyBonus: z.boolean(),
  /** Whether the reward for finishing onboarding was collected. Whoever has a Garden has finished it. */
  profileClaimed: z.boolean(),
  social: z.object({
    /** Connection rewards collected this week, of the two a week allows. */
    connectionsClaimed: z.number().int().min(0).max(2),
    connectionAvailable: z.boolean(),
    keepInTouchClaimed: z.boolean(),
    keepInTouchAvailable: z.boolean(),
  }),
})

/** `GET /api/garden`, and what a command answers. `revision` is 0 until the first command. */
export const GardenSchema = z.object({
  revision: RevisionSchema,
  balance: z.number().int().min(0).max(GARDEN_MAX_BALANCE),
  /** Placed items, oldest first. */
  owned: z.array(z.string()),
  /** Geodes opened so far; placing one is free. */
  unlocks: z.array(z.string()),
  positions: z.record(z.string(), z.object({ x: z.number(), y: z.number() })),
  /** What each placed item cost, which is what removing it refunds. */
  costs: z.record(z.string(), z.number().int().nonnegative()),
  canUndo: z.boolean(),
  rewards: GardenRewardsSchema,
})

export type GardenCommand = z.infer<typeof GardenCommandSchema>
export type GardenRewards = z.infer<typeof GardenRewardsSchema>
export type Garden = z.infer<typeof GardenSchema>
