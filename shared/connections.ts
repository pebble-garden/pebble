import { z } from 'zod'
import { PersonSchema, TimestampSchema, UuidSchema, pageSchema } from './api.js'

/** Where a relationship began. */
export const RelationshipModeSchema = z.enum(['friends', 'dating'])

/**
 * How many of the day's connection requests the signed-in user has left. `availableAt` is null
 * while requests remain, otherwise the moment the next one comes free.
 */
export const RequestAllowanceSchema = z.object({
  limit: z.number().int().positive(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  availableAt: TimestampSchema.nullable(),
})

/** The connection between the signed-in user and one other person. */
export const ConnectionStateSchema = z.object({
  status: z.enum(['none', 'sent', 'incoming', 'connected']),
  // The pair's conversation, once they are connected.
  conversationId: UuidSchema.nullable(),
})

/** A request that waits for an answer, with the person on its other side. */
export const ConnectionRequestSchema = z.object({
  person: PersonSchema,
  // Null for a request made before modes were recorded.
  mode: RelationshipModeSchema.nullable(),
  requestedAt: TimestampSchema,
})
export const ConnectionRequestPageSchema = pageSchema(ConnectionRequestSchema)

/** Someone the signed-in user is connected to. */
export const ConnectionSchema = z.object({
  person: PersonSchema,
  mode: RelationshipModeSchema.nullable(),
  conversationId: UuidSchema.nullable(),
  connectedAt: TimestampSchema,
})
export const ConnectionPageSchema = pageSchema(ConnectionSchema)

export type RelationshipMode = z.infer<typeof RelationshipModeSchema>
export type RequestAllowance = z.infer<typeof RequestAllowanceSchema>
export type ConnectionState = z.infer<typeof ConnectionStateSchema>
export type ConnectionRequest = z.infer<typeof ConnectionRequestSchema>
export type Connection = z.infer<typeof ConnectionSchema>
