import { z } from 'zod'
import { PersonSchema, RequestIdSchema, TimestampSchema, UuidSchema, pageSchema } from './api.js'
import { RelationshipModeSchema } from './connections.js'
import { storedText } from './text.js'

export const MESSAGE_MAX_LENGTH = 2000

/** An inbox row stops counting unread messages here. */
export const UNREAD_COUNT_CAP = 99

/**
 * A position in a conversation. Messages are numbered 1, 2, 3, … without gaps, and a read
 * position of 0 means nothing has been read.
 */
const SeqSchema = z.number().int().nonnegative().safe()
const CountSchema = z.number().int().nonnegative().safe()

export const MessageSchema = z.object({
  id: UuidSchema,
  conversationId: UuidSchema,
  seq: SeqSchema,
  senderId: UuidSchema,
  body: z.string(),
  createdAt: TimestampSchema,
})

/** The conversation between the signed-in user and one other person, as the user sees it. */
export const ConversationSchema = z.object({
  id: UuidSchema,
  // The other participant.
  person: PersonSchema,
  // Where the two met. Null for a connection made before modes were recorded.
  mode: RelationshipModeSchema.nullable(),
  createdAt: TimestampSchema,
  latestMessage: MessageSchema.nullable(),
  // Messages from the other person that the user has not read, counted up to `UNREAD_COUNT_CAP`.
  unreadCount: CountSchema.max(UNREAD_COUNT_CAP),
  // The newest message the user has read, and the newest the other person has read.
  lastReadSeq: SeqSchema,
  peerLastReadSeq: SeqSchema,
})
export const ConversationPageSchema = pageSchema(ConversationSchema)

/** A page of a conversation's messages, newest first. */
export const MessagePageSchema = pageSchema(MessageSchema)

export const SendMessageSchema = z.object({
  body: z.string().trim().pipe(storedText(MESSAGE_MAX_LENGTH).min(1)),
  requestId: RequestIdSchema,
}).strict()

/** `seq` is the newest message the user has seen. */
export const MarkReadSchema = z.object({ seq: SeqSchema }).strict()
export const ReadStateSchema = z.object({ lastReadSeq: SeqSchema })

export const TypingSchema = z.object({ typing: z.boolean() }).strict()

/** What waits for the user in Messages. */
export const MessagingActivitySchema = z.object({ unreadConversations: CountSchema, incomingRequests: CountSchema })

export type Message = z.infer<typeof MessageSchema>
export type Conversation = z.infer<typeof ConversationSchema>
export type SendMessage = z.infer<typeof SendMessageSchema>
