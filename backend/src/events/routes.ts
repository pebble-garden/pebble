import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { EventsQuerySchema } from '../../../shared/events.js'
import type { AppEnv } from '../context.js'
import { DEFAULT_PAGE_SIZE, decodeCursor, pageOf } from '../http/pagination.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { param, query } from '../http/validate.js'
import { EventPositionSchema, getEvent, listCategories, listEvents } from './service.js'

const lists: Limit = { name: 'events.list', max: 100, windowSeconds: 15 * 60 }
// A chat draws a card for every event shared in it, so single events are read far more often.
const reads: Limit = { name: 'events.detail', max: 600, windowSeconds: 15 * 60 }

/** Mounted at `/api/events`. The directory is public: neither route takes a session. */
export function eventsRoutes() {
  const app = new Hono<AppEnv>()

  app.get('/', rateLimit(lists, 'ip'), async c => {
    const { cursor, limit = DEFAULT_PAGE_SIZE, latitude, longitude, ...criteria } = query(c, EventsQuerySchema, ['category'])
    const filter = {
      ...criteria,
      from: latitude === undefined || longitude === undefined ? null : { latitude, longitude },
      after: cursor ? decodeCursor(cursor, EventPositionSchema) : null,
    }
    const [{ rows, total }, categories] = await Promise.all([listEvents(c.var.deps.db, filter, limit + 1), listCategories(c.var.deps.db)])
    const { items, nextCursor } = pageOf(rows, limit, row => row.position)
    return c.json({ items: items.map(row => row.event), nextCursor, categories, total })
  })

  app.get('/:eventId', rateLimit(reads, 'ip'), async c =>
    c.json(await getEvent(c.var.deps.db, param(c, 'eventId', UuidSchema))))

  return app
}
