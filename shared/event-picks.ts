import { z } from 'zod'
import { EventSchema } from './events.js'

/** How many events one conversation is offered at a time. */
export const EVENT_PICKS_LIMIT = 3

/**
 * Why an event was picked for two people: an interest they share, one of the viewer's, one of
 * the other person's, or one of each. The app words it. Only interests that the two show on
 * their own profiles are named.
 */
export const EventPickReasonSchema = z.object({
  kind: z.enum(['shared', 'viewer', 'peer', 'both']),
  viewerInterest: z.string().nullable(),
  peerInterest: z.string().nullable(),
})

export const EventPickSchema = z.object({ event: EventSchema, reason: EventPickReasonSchema })

/** The answer of `GET /api/event-picks/:conversationId`: the best picks first. */
export const EventPicksSchema = z.object({
  picks: z.array(EventPickSchema).max(EVENT_PICKS_LIMIT),
  // Names the ranking that chose the picks.
  algorithmVersion: z.string(),
})

export type EventPickReason = z.infer<typeof EventPickReasonSchema>
export type EventPick = z.infer<typeof EventPickSchema>
export type EventPicks = z.infer<typeof EventPicksSchema>
