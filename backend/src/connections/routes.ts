import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { PageQuerySchema, TimestampSchema, UuidSchema } from '../../../shared/api.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { DEFAULT_PAGE_SIZE, decodeCursor, pageOf } from '../http/pagination.js'
import { param, query } from '../http/validate.js'
import {
  acceptRequest, cancelRequest, declineRequest, disconnect, getConnection, getRequestAllowance, listConnections, listRequests,
} from './service.js'

const PositionSchema = z.object({ at: TimestampSchema, userId: UuidSchema })

function page(c: Context<AppEnv>) {
  const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
  return { position: cursor ? decodeCursor(cursor, PositionSchema) : null, limit }
}

/** Mounted at `/api/connections`. */
export function connectionsRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => {
    const { position, limit } = page(c)
    const rows = await listConnections(c.var.deps.db, c.var.user.id, position, limit + 1)
    return c.json(pageOf(rows, limit, row => ({ at: row.connectedAt, userId: row.person.id })))
  })

  app.get('/requests/allowance', async c => c.json(await getRequestAllowance(c.var.deps.db, c.var.user.id)))

  for (const direction of ['incoming', 'sent'] as const) {
    app.get(`/requests/${direction}`, async c => {
      const { position, limit } = page(c)
      const rows = await listRequests(c.var.deps.db, c.var.user.id, direction, position, limit + 1)
      return c.json(pageOf(rows, limit, row => ({ at: row.requestedAt, userId: row.person.id })))
    })
  }

  app.post('/requests/incoming/:userId/accept', async c =>
    c.json(await acceptRequest(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))))
  app.delete('/requests/incoming/:userId', async c => {
    await declineRequest(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))
    return c.body(null, 204)
  })
  app.delete('/requests/sent/:userId', async c => {
    await cancelRequest(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))
    return c.body(null, 204)
  })

  app.get('/:userId', async c => c.json(await getConnection(c.var.deps.db, c.var.user.id, param(c, 'userId', UuidSchema))))
  app.delete('/:userId', async c => {
    await disconnect(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))
    return c.body(null, 204)
  })

  return app
}
