import { z } from 'zod'
import {
  ConversationPageSchema, ConversationSchema, MessagePageSchema, MessageSchema, MessagingActivitySchema, ReadStateSchema,
  type SendMessage,
} from '../../../../shared/messaging'
import { authorizedRequest } from '../../auth/authorizedRequest'

/** How many conversations an inbox page holds, and how many messages a page of a chat. */
const PAGE_SIZE = 50

const page = (cursor: string | null) => `?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
const conversation = (id: string) => `/api/conversations/${encodeURIComponent(id)}`

export const messaging = {
  /** A page of the inbox, latest activity first. `cursor` is the `nextCursor` of the page before it. */
  inbox: (cursor: string | null, signal?: AbortSignal) => authorizedRequest(`/api/conversations${page(cursor)}`, ConversationPageSchema, { signal }),
  /** What waits for the user: conversations with something unread, and requests to answer. */
  activity: (signal?: AbortSignal) => authorizedRequest('/api/conversations/activity', MessagingActivitySchema, { signal }),
  /** One conversation as the user sees it. Rejects with `not_found` once the two are out of contact. */
  conversation: (id: string, signal?: AbortSignal) => authorizedRequest(conversation(id), ConversationSchema, { signal }),
  /** A page of a conversation's messages, newest first. Without a cursor, the newest ones. */
  messages: (id: string, cursor: string | null, signal?: AbortSignal) => authorizedRequest(`${conversation(id)}/messages${page(cursor)}`, MessagePageSchema, { signal }),
  /** Sending again with the same `requestId` answers with the first message and stores nothing. */
  send: (id: string, message: SendMessage) => authorizedRequest(`${conversation(id)}/messages`, MessageSchema, { body: message }),
  /** Records that the user has read up to message `seq`. */
  markRead: (id: string, seq: number, signal?: AbortSignal) => authorizedRequest(`${conversation(id)}/read`, ReadStateSchema, { body: { seq }, signal }),
  /** Tells the other person that the user started or stopped typing. */
  typing: (id: string, typing: boolean, options: { expectedUserId: string; signal: AbortSignal }) =>
    authorizedRequest(`${conversation(id)}/typing`, z.null(), { body: { typing }, ...options }),
}
