import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { param } from '../http/validate.js'
import { pickEvents } from './service.js'

// The app asks again every minute while a chat is on screen.
const picks: Limit = { name: 'event-picks.list', max: 120, windowSeconds: 15 * 60 }

/** Mounted at `/api/event-picks`. */
export function eventPicksRoutes() {
  const app = new Hono<AppEnv>()

  app.get('/:conversationId', requireUser, rateLimit(picks), async c =>
    c.json(await pickEvents(c.var.deps.db, c.var.user.id, param(c, 'conversationId', UuidSchema))))

  return app
}
