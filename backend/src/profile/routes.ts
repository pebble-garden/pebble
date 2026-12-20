import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { SaveProfileCustomizationSchema } from '../../../shared/profile-customization.js'
import { SaveProfileDetailsSchema } from '../../../shared/profile-details.js'
import { ProfileViewQuerySchema, SaveProfileSchema } from '../../../shared/profile.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { notFound } from '../http/errors.js'
import { rateLimit } from '../http/rate-limit.js'
import { body, param, query } from '../http/validate.js'
import { getCustomization, getDetails, saveCustomization, saveDetails, saveProfile, viewProfile } from './service.js'

const saves = (what: string) => rateLimit({ name: `profile.${what}`, max: 30, windowSeconds: 60 })

/**
 * Mounted at `/api/profile`: the signed-in user's own profile. Reading it is part of the
 * account summary (`GET /api/account`).
 */
export function profileRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.put('/', saves('save'), async c =>
    c.json(await saveProfile(c.var.deps, c.var.user.id, await body(c, SaveProfileSchema))))

  app.get('/details', async c => c.json(await getDetails(c.var.deps.db, c.var.user.id)))
  app.put('/details', saves('details'), async c =>
    c.json(await saveDetails(c.var.deps, c.var.user.id, await body(c, SaveProfileDetailsSchema))))

  app.get('/customization', async c => c.json(await getCustomization(c.var.deps.db, c.var.user.id)))
  app.put('/customization', saves('customization'), async c =>
    c.json(await saveCustomization(c.var.deps, c.var.user.id, await body(c, SaveProfileCustomizationSchema))))

  return app
}

/** Mounted at `/api/profiles`: other people's profiles, by user id. */
export function profilesRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/:userId', async c => {
    const { mode } = query(c, ProfileViewQuerySchema)
    const view = await viewProfile(c.var.deps.db, c.var.user.id, param(c, 'userId', UuidSchema), mode)
    if (!view) throw notFound('not_found', 'This profile isn’t available.')
    return c.json(view)
  })

  return app
}
