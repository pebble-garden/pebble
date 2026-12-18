import { Hono } from 'hono'
import { z } from 'zod'
import { PageQuerySchema, UuidSchema } from '../../../shared/api.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { decodeCursor, DEFAULT_PAGE_SIZE, pageOf } from '../http/pagination.js'
import { rateLimit } from '../http/rate-limit.js'
import { param, query } from '../http/validate.js'
import { getMyUsage, getUsageSummary, getUsageUserPhoto, listUsageUsers, recordHeartbeat, recordProfileOpen } from './service.js'

/** Mounted at `/api/usage`. */
export function usageRoutes() {
  const app = new Hono<AppEnv>()

  // The one route here that takes no session: totals only.
  app.get('/summary', rateLimit({ name: 'usage.summary', max: 60, windowSeconds: 60 }, 'ip'), async c =>
    c.json(await getUsageSummary(c.var.deps.db)))

  app.get('/', requireUser, rateLimit({ name: 'usage.mine', max: 60, windowSeconds: 60 }), async c =>
    c.json(await getMyUsage(c.var.deps.db, c.var.user.id)))

  app.post('/heartbeat', requireUser, rateLimit({ name: 'usage.heartbeat', max: 12, windowSeconds: 60 }), async c => {
    await recordHeartbeat(c.var.deps.db, c.var.user.id)
    return c.body(null, 204)
  })

  app.post('/profile-open', requireUser, rateLimit({ name: 'usage.profile-open', max: 300, windowSeconds: 3600 }), async c => {
    await recordProfileOpen(c.var.deps.db, c.var.user.id)
    return c.body(null, 204)
  })

  app.get('/admin/users', requireUser, rateLimit({ name: 'usage.admin-users', max: 300, windowSeconds: 60 }), async c => {
    const { cursor, limit = DEFAULT_PAGE_SIZE } = query(c, PageQuerySchema)
    const after = cursor ? decodeCursor(cursor, z.object({ id: UuidSchema })).id : null
    const rows = await listUsageUsers(c.var.deps, c.var.user.id, after, limit + 1)
    return c.json(pageOf(rows, limit, row => ({ id: row.id })))
  })

  app.get('/admin/users/:userId/photo', requireUser, rateLimit({ name: 'usage.admin-photo', max: 600, windowSeconds: 60 }), async c => {
    const photo = await getUsageUserPhoto(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))
    // Copied, because a response takes bytes over a plain ArrayBuffer and storage promises less.
    return c.body(new Uint8Array(photo.body), 200, { 'Content-Type': photo.contentType, 'X-Content-Type-Options': 'nosniff' })
  })

  return app
}
