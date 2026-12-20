import { Hono } from 'hono'
import { SaveSettingsSchema } from '../../../shared/settings.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { getSettings, saveSettings } from './service.js'

/** Mounted at `/api/settings`. */
export function settingsRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => c.json(await getSettings(c.var.deps.db, c.var.user.id)))
  app.put('/', rateLimit({ name: 'settings.save', max: 30, windowSeconds: 60 }), async c =>
    c.json(await saveSettings(c.var.deps, c.var.user.id, await body(c, SaveSettingsSchema))))

  return app
}
