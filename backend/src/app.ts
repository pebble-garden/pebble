import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { accountRoutes } from './account/routes.js'
import { authRoutes } from './auth/routes.js'
import { blocksRoutes } from './blocks/routes.js'
import { connectionsRoutes } from './connections/routes.js'
import type { AppEnv, AuthedUser, Deps } from './context.js'
import { conversationsRoutes } from './conversations/routes.js'
import { datingRoutes } from './dating/routes.js'
import { reachesLeader } from './db/leader.js'
import { eventPicksRoutes } from './event-picks/routes.js'
import { eventsRoutes } from './events/routes.js'
import { friendsRoutes } from './friends/routes.js'
import { gardenRoutes } from './garden/routes.js'
import { limitBody } from './http/body-limit.js'
import { liveSessionIds } from './auth/store.js'
import { ApiError, databaseError, databaseUnreachable, errorBody, forbidden, unauthorized, unavailable } from './http/errors.js'
import { allowedOrigins } from './http/origins.js'
import { locationsRoutes } from './locations/routes.js'
import { photosRoutes } from './photos/routes.js'
import { profileRoutes, profilesRoutes } from './profile/routes.js'
import { pushRoutes } from './push/routes.js'
import { reportsRoutes } from './reports/routes.js'
import { scheduleRoutes } from './schedule/routes.js'
import { settingsRoutes } from './settings/routes.js'
import { usageRoutes } from './usage/routes.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Client address, trusting only the configured number of proxy hops in X-Forwarded-For. */
function clientIp(c: Parameters<typeof getConnInfo>[0], trustedHops: number) {
  if (trustedHops > 0) {
    const forwarded = (c.req.header('X-Forwarded-For') ?? '').split(',').map(part => part.trim()).filter(Boolean)
    const candidate = forwarded[forwarded.length - trustedHops]
    if (candidate) return candidate
  }
  try { return getConnInfo(c).remote.address ?? 'unknown' } catch { return 'unknown' }
}

/**
 * Whether a request failed because the caller's account was deleted while it ran: a write that
 * refers to them fails its foreign key, and their session is gone with the account. Such a
 * request is answered as the caller's next one would be, with 401.
 */
async function callerDeleted(deps: Deps, user: AuthedUser | undefined, error: Error) {
  if (!user || !databaseError(error, '23503')) return false
  return !(await liveSessionIds(deps.db, [user.sessionId])).has(user.sessionId)
}

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>()
  const origins = allowedOrigins(deps.env)

  app.use('*', async (c, next) => {
    c.set('deps', deps)
    c.set('requestId', c.req.header('X-Request-Id')?.slice(0, 64) ?? crypto.randomUUID())
    c.set('clientIp', clientIp(c, deps.env.TRUST_PROXY_HOPS))
    await next()
    c.header('X-Request-Id', c.var.requestId)
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'private, no-store')
  })
  app.use('/api/*', cors({
    origin: origin => (origins.has(origin) ? origin : null),
    allowHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // `set-auth-token` carries the bearer token of a new session to native clients.
    exposeHeaders: ['X-Request-Id', 'Retry-After', 'set-auth-token'],
    maxAge: 600,
  }))
  // A session may ride on a cookie, which a browser attaches to requests from any page, so a
  // write must come from one of our own origins. Clients that are not browser pages send no Origin.
  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('Origin')
    if (origin !== undefined && !SAFE_METHODS.has(c.req.method) && !origins.has(origin)) {
      throw forbidden('origin_not_allowed', 'This origin may not call the API.')
    }
    await next()
  })
  app.use('/api/*', limitBody)

  // Liveness: this process serves. It asks nothing of the database.
  app.get('/api/health', c => c.json({ status: 'ok' }))
  // Readiness: this instance can do its work, which takes the database's leader.
  app.get('/api/ready', async c => {
    if (!await reachesLeader(deps.db)) throw unavailable('database_unavailable', 'The database cannot be reached right now.')
    return c.json({ status: 'ok' })
  })
  app.route('/api/auth', authRoutes())
  app.route('/api/account', accountRoutes())
  app.route('/api/profile', profileRoutes())
  app.route('/api/profiles', profilesRoutes())
  app.route('/api/photos', photosRoutes())
  app.route('/api/settings', settingsRoutes())
  app.route('/api/garden', gardenRoutes())
  app.route('/api/usage', usageRoutes())
  app.route('/api/blocks', blocksRoutes())
  app.route('/api/reports', reportsRoutes())
  app.route('/api/locations', locationsRoutes())
  app.route('/api/friends', friendsRoutes())
  app.route('/api/dating', datingRoutes())
  app.route('/api/schedule', scheduleRoutes())
  app.route('/api/connections', connectionsRoutes())
  app.route('/api/conversations', conversationsRoutes())
  app.route('/api/events', eventsRoutes())
  app.route('/api/event-picks', eventPicksRoutes())
  app.route('/api/push', pushRoutes())

  app.notFound(c => c.json(errorBody(new ApiError(404, 'not_found', 'Not found.')), 404))
  app.onError(async (error, c) => {
    const known = error instanceof ApiError ? error
      : databaseUnreachable(error) ? unavailable('database_unavailable', 'The database cannot be reached right now.')
      : await callerDeleted(deps, c.var.user, error) ? unauthorized() : null
    if (known) {
      for (const [name, value] of Object.entries(known.headers ?? {})) c.header(name, value)
      return c.json(errorBody(known), known.status)
    }
    console.error(`[${c.var.requestId}] ${c.req.method} ${c.req.path}`, error)
    return c.json(errorBody(new ApiError(500, 'internal_error', 'Something went wrong. Please try again.')), 500)
  })
  return app
}
