import { Hono } from 'hono'
import { z } from 'zod'
import { PageQuerySchema, TimestampSchema, UuidSchema } from '../../../shared/api.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { decodeCursor, DEFAULT_PAGE_SIZE, pageOf } from '../http/pagination.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { param, query } from '../http/validate.js'
import { blockUser, getBlockState, listBlocks, unblockUser } from './service.js'

const CursorSchema = z.object({ blockedAt: TimestampSchema, userId: UuidSchema })

// Each block and unblock makes the other person's open app refetch.
const changes: Limit = { name: 'blocks.change', max: 30, windowSeconds: 60 }

/** Mounted at `/api/blocks`. */
export function blocksRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => {
    const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
    const after = cursor ? decodeCursor(cursor, CursorSchema) : null
    const rows = await listBlocks(c.var.deps.db, c.var.user.id, after, limit + 1)
    return c.json(pageOf(rows, limit, row => ({ blockedAt: row.blockedAt, userId: row.userId })))
  })
  app.get('/:userId', async c => c.json(await getBlockState(c.var.deps.db, c.var.user.id, param(c, 'userId', UuidSchema))))
  app.put('/:userId', rateLimit(changes), async c => c.json(await blockUser(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))))
  app.delete('/:userId', rateLimit(changes), async c => {
    await unblockUser(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))
    return c.body(null, 204)
  })

  return app
}
