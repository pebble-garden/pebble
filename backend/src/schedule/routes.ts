import { Hono } from 'hono'
import { AvailabilityWindowsSchema, SaveScheduleSchema } from '../../../shared/schedule.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { getSchedule, listAvailabilityWindows, saveAvailabilityWindows, saveSchedule } from './service.js'

/** Mounted at `/api/schedule`. */
export function scheduleRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => c.json(await getSchedule(c.var.deps.db, c.var.user.id)))
  app.put('/', rateLimit({ name: 'schedule.save', max: 30, windowSeconds: 60 }), async c =>
    c.json(await saveSchedule(c.var.deps, c.var.user.id, await body(c, SaveScheduleSchema))))

  app.get('/windows', async c => c.json({ windows: await listAvailabilityWindows(c.var.deps.db, c.var.user.id) }))
  app.put('/windows', rateLimit({ name: 'schedule.windows', max: 30, windowSeconds: 60 }), async c =>
    c.json({ windows: await saveAvailabilityWindows(c.var.deps, c.var.user.id, (await body(c, AvailabilityWindowsSchema)).windows) }))

  return app
}
