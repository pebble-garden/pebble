import { z } from 'zod'
import { UuidSchema } from './api.js'

/** Someone started or stopped typing in a conversation. */
export const TypingEventSchema = z.object({ conversationId: UuidSchema, userId: UuidSchema, typing: z.boolean() })

/**
 * What the realtime socket (`/api/realtime`) tells an open app, in a frame
 * `{ "type": "event", "event": …, "data"?: … }`. `changed` carries nothing: something the user
 * can see changed, and the app reads it again. `typing` is the one event with data.
 */
export const RealtimeEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('changed') }),
  z.object({ event: z.literal('typing'), data: TypingEventSchema }),
])

export type TypingEvent = z.infer<typeof TypingEventSchema>
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>
