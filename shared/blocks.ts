import { z } from 'zod'
import { pageSchema, TimestampSchema, UuidSchema } from './api.js'

// A user only ever reads the blocks they placed themselves. Nothing here says who has blocked
// them, so no answer can tell a blocked person that they were blocked.

/** One person the signed-in user has blocked. */
const BlockSchema = z.object({
  // The person who is blocked.
  userId: UuidSchema,
  // Their display name, so the list says whom it holds. Null when they have no profile.
  displayName: z.string().nullable(),
  blockedAt: TimestampSchema,
})

/** The answer of `GET /api/blocks`: the people the user has blocked, most recent first. */
export const BlockListSchema = pageSchema(BlockSchema)

/**
 * Whether the signed-in user has blocked `userId`: the answer of `GET` and `PUT
 * /api/blocks/:userId`. It is false for someone who has blocked the user and for an id that
 * belongs to nobody alike.
 */
export const BlockStateSchema = z.object({
  userId: UuidSchema,
  blocked: z.boolean(),
})

export type Block = z.infer<typeof BlockSchema>
