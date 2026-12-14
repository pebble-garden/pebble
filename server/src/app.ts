import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { authRoutes } from './auth/routes.js'
import type { AppEnv, Deps } from './context.js'
import { ApiError, errorBody } from './http/errors.js'

/** Client address, trusting only the configured number of proxy hops in X-Forwarded-For. */
function clientIp(c: Parameters<typeof getConnInfo>[0], trustedHops: number) {
  if (trustedHops > 0) {
    const forwarded = (c.req.header('X-Forwarded-For') ?? '').split(',').map(part => part.trim()).filter(Boolean)
    const candidate = forwarded[forwarded.length - trustedHops]
    if (candidate) return candidate
  }
  try { return getConnInfo(c).remote.address ?? 'unknown' } catch { return 'unknown' }
}

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>()
  const origins = new Set([new URL(deps.env.APP_URL).origin, ...deps.env.CORS_ORIGINS])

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
    exposeHeaders: ['X-Request-Id', 'Retry-After'],
    maxAge: 600,
  }))
  app.use('/api/*', bodyLimit({
    maxSize: 64 * 1024,
    onError: () => { throw new ApiError(413, 'payload_too_large', 'The request is too large.') },
  }))

  app.get('/api/health', c => c.json({ status: 'ok' }))
  app.route('/api/auth', authRoutes())

  app.notFound(c => c.json(errorBody(new ApiError(404, 'not_found', 'Not found.')), 404))
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      for (const [name, value] of Object.entries(error.headers ?? {})) c.header(name, value)
      return c.json(errorBody(error), error.status)
    }
    console.error(`[${c.var.requestId}] ${c.req.method} ${c.req.path}`, error)
    return c.json(errorBody(new ApiError(500, 'internal_error', 'Something went wrong. Please try again.')), 500)
  })
  return app
}
