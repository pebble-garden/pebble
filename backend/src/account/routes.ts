import { Hono } from 'hono'
import { DeleteAccountSchema, OnboardingSchema } from '../../../shared/account.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body } from '../http/validate.js'
import { onboard } from '../profile/service.js'
import { deleteAccount, getAccount } from './service.js'

/** Mounted at `/api/account`. */
export function accountRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => c.json(await getAccount(c.var.deps.db, c.var.user.id)))

  app.post('/onboarding', rateLimit({ name: 'account.onboarding', max: 10, windowSeconds: 60 }), async c => {
    const profile = await onboard(c.var.deps, c.var.user.id, await body(c, OnboardingSchema))
    return c.json({ onboarded: true, profile })
  })

  app.delete('/', rateLimit({ name: 'account.delete', max: 5, windowSeconds: 60 * 60 }), async c => {
    await body(c, DeleteAccountSchema)
    await deleteAccount(c.var.deps, c.var.user.id)
    return c.body(null, 204)
  })

  return app
}
