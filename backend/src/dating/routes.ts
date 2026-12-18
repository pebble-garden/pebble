import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { DatingRecommendationsRequestSchema, SetDatingEnabledSchema } from '../../../shared/dating-live.js'
import { SaveDatingPreferencesSchema } from '../../../shared/dating.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { profileCardContent, type CardContent } from '../friends/card-content.js'
import { rateLimit } from '../http/rate-limit.js'
import { body, param } from '../http/validate.js'
import { datingRecommendations, getDatingPreferences, getDatingStatus, requestDate, saveDatingPreferences, setDatingEnabled } from './service.js'

/** Mounted at `/api/dating`. `cardContent` decides what a card shows of a person. */
export function datingRoutes(cardContent: CardContent = profileCardContent) {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/preferences', async c => c.json(await getDatingPreferences(c.var.deps.db, c.var.user.id)))
  app.put('/preferences', rateLimit({ name: 'dating.preferences', max: 30, windowSeconds: 60 }), async c =>
    c.json(await saveDatingPreferences(c.var.deps, c.var.user.id, await body(c, SaveDatingPreferencesSchema))))

  app.get('/status', async c => c.json(await getDatingStatus(c.var.deps.db, c.var.user.id)))
  app.put('/enabled', rateLimit({ name: 'dating.enabled', max: 30, windowSeconds: 60 }), async c =>
    c.json(await setDatingEnabled(c.var.deps, c.var.user.id, await body(c, SetDatingEnabledSchema))))

  app.post('/recommendations', rateLimit({ name: 'dating.recommendations', max: 60, windowSeconds: 60 }), async c =>
    c.json(await datingRecommendations(c.var.deps.db, cardContent, c.var.user.id, await body(c, DatingRecommendationsRequestSchema))))

  app.post('/requests/:userId', rateLimit({ name: 'dating.requests', max: 60, windowSeconds: 60 }), async c =>
    c.json(await requestDate(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))))

  return app
}
