import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../context.js'
import { unauthorized } from '../http/errors.js'
import { sessionIsActive } from './service.js'
import { verifyAccessToken } from './tokens.js'

/** Extracts a bearer token from an Authorization header value. */
export function bearer(header: string | undefined) {
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(header ?? '')
  return match?.[1] ?? null
}

/**
 * Requires a valid access token whose session is still active, so signing out or a ban takes
 * effect immediately rather than when the token expires.
 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const { db, env } = c.var.deps
  const token = bearer(c.req.header('Authorization'))
  const claims = token ? await verifyAccessToken(env.AUTH_JWT_SECRET, token) : null
  if (!claims || !(await sessionIsActive(db, claims.sub, claims.sid))) throw unauthorized()
  c.set('user', { id: claims.sub, sessionId: claims.sid })
  await next()
})
