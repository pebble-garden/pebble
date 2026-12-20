import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../context.js'
import { unauthorized } from '../http/errors.js'
import { readSession } from './session.js'

/**
 * Requires a live session, sent as the session cookie or as a bearer token. Signing out or a ban
 * takes effect on the next request.
 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = await readSession(c.var.deps.auth, c.req.raw.headers)
  if (!session || session.banned) throw unauthorized()
  c.set('user', { id: session.id, sessionId: session.sessionId })
  await next()
})
