import { Hono } from 'hono'
import { RegisterPushDeviceSchema, RemovePushDeviceSchema } from '../../../shared/push.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { registerDevice, removeDevice } from './service.js'

// The app registers its token again at every start. Both routes count against the one limit.
const devices: Limit = { name: 'push.devices', max: 60, windowSeconds: 15 * 60 }

/** Mounted at `/api/push`. */
export function pushRoutes() {
  const app = new Hono<AppEnv>()

  app.post('/devices', requireUser, rateLimit(devices), async c => {
    await registerDevice(c.var.deps.db, c.var.user.id, await body(c, RegisterPushDeviceSchema))
    return c.body(null, 204)
  })

  // The token travels in the body: it is the device's address at the push service, and a path
  // would put it in every access log on the way.
  app.delete('/devices', requireUser, rateLimit(devices), async c => {
    const { token } = await body(c, RemovePushDeviceSchema)
    await removeDevice(c.var.deps.db, c.var.user.id, token)
    return c.body(null, 204)
  })

  return app
}
