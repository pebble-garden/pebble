import { Hono } from 'hono'
import { GardenCommandSchema } from '../../../shared/garden.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { getGarden, runGardenCommand } from './service.js'

/** Mounted at `/api/garden`. */
export function gardenRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser, rateLimit({ name: 'garden.requests', max: 120, windowSeconds: 60 }))

  app.get('/', async c => c.json(await getGarden(c.var.deps.db, c.var.user.id)))
  app.post('/commands', async c =>
    c.json(await runGardenCommand(c.var.deps, c.var.user.id, await body(c, GardenCommandSchema))))

  return app
}
