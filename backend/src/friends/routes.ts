import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { FriendsRecommendationsRequestSchema } from '../../../shared/friends-discovery.js'
import { SaveFriendsSearchPreferencesSchema } from '../../../shared/friends-search-preferences.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body, param } from '../http/validate.js'
import { profileCardContent, type CardContent } from './card-content.js'
import { friendsRecommendations, getFriendsPreferences, getFriendsStatus, requestFriend, saveFriendsPreferences, startFriends } from './service.js'

/** Mounted at `/api/friends`. `cardContent` decides what a card shows of a person. */
export function friendsRoutes(cardContent: CardContent = profileCardContent) {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/preferences', async c => c.json(await getFriendsPreferences(c.var.deps.db, c.var.user.id)))
  app.put('/preferences', rateLimit({ name: 'friends.preferences', max: 30, windowSeconds: 60 }), async c =>
    c.json(await saveFriendsPreferences(c.var.deps, c.var.user.id, await body(c, SaveFriendsSearchPreferencesSchema))))

  app.get('/status', async c => c.json(await getFriendsStatus(c.var.deps.db, c.var.user.id)))
  app.post('/start', rateLimit({ name: 'friends.start', max: 30, windowSeconds: 60 }), async c =>
    c.json(await startFriends(c.var.deps, c.var.user.id)))

  app.post('/recommendations', rateLimit({ name: 'friends.recommendations', max: 60, windowSeconds: 60 }), async c =>
    c.json(await friendsRecommendations(c.var.deps.db, cardContent, c.var.user.id, await body(c, FriendsRecommendationsRequestSchema))))

  app.post('/requests/:userId', rateLimit({ name: 'friends.requests', max: 60, windowSeconds: 60 }), async c =>
    c.json(await requestFriend(c.var.deps, c.var.user.id, param(c, 'userId', UuidSchema))))

  return app
}
