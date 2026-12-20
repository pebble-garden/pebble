import { Hono } from 'hono'
import { z } from 'zod'
import { PageQuerySchema, TimestampSchema, UuidSchema } from '../../../shared/api.js'
import { MarkReadSchema, SendMessageSchema, TypingSchema } from '../../../shared/messaging.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { DEFAULT_PAGE_SIZE, decodeCursor, pageOf } from '../http/pagination.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { body, param, query } from '../http/validate.js'
import { announceTyping, getActivity, getConversation, listConversations, listMessages, markRead, sendMessage } from './service.js'

const sends: Limit = { name: 'conversations.send', max: 30, windowSeconds: 60 }
const typing: Limit = { name: 'conversations.typing', max: 120, windowSeconds: 60 }

const InboxPositionSchema = z.object({ at: TimestampSchema, id: UuidSchema })
const MessagePositionSchema = z.object({ seq: z.number().int().positive().safe() })

/** Mounted at `/api/conversations`. */
export function conversationsRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => {
    const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
    const position = cursor ? decodeCursor(cursor, InboxPositionSchema) : null
    const rows = await listConversations(c.var.deps.db, c.var.user.id, position, limit + 1)
    return c.json(pageOf(rows, limit, row => ({ at: row.latestMessage?.createdAt ?? row.createdAt, id: row.id })))
  })

  app.get('/activity', async c => c.json(await getActivity(c.var.deps.db, c.var.user.id)))

  app.get('/:conversationId', async c =>
    c.json(await getConversation(c.var.deps.db, c.var.user.id, param(c, 'conversationId', UuidSchema))))

  app.get('/:conversationId/messages', async c => {
    const conversationId = param(c, 'conversationId', UuidSchema)
    const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
    const before = cursor ? decodeCursor(cursor, MessagePositionSchema) : null
    const rows = await listMessages(c.var.deps.db, c.var.user.id, conversationId, before?.seq ?? null, limit + 1)
    return c.json(pageOf(rows, limit, row => ({ seq: row.seq })))
  })

  app.post('/:conversationId/messages', rateLimit(sends), async c => {
    const conversationId = param(c, 'conversationId', UuidSchema)
    return c.json(await sendMessage(c.var.deps, c.var.user.id, conversationId, await body(c, SendMessageSchema)), 201)
  })

  app.post('/:conversationId/read', async c => {
    const conversationId = param(c, 'conversationId', UuidSchema)
    const { seq } = await body(c, MarkReadSchema)
    return c.json(await markRead(c.var.deps, c.var.user.id, conversationId, seq))
  })

  app.post('/:conversationId/typing', rateLimit(typing), async c => {
    const conversationId = param(c, 'conversationId', UuidSchema)
    const input = await body(c, TypingSchema)
    await announceTyping(c.var.deps, c.var.user.id, conversationId, input.typing)
    return c.body(null, 204)
  })

  return app
}
