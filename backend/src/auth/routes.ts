import { Hono } from 'hono'
import type { AppEnv } from '../context.js'
import { take, type Limit } from '../http/rate-limit.js'
import { BANNED, CLIENT_IP_HEADER } from './auth.js'
import { readSession } from './session.js'

const BASE_PATH = '/api/auth'

const credentials: Limit = { name: 'auth.credentials', max: 30, windowSeconds: 300 }
const links: Limit = { name: 'auth.links', max: 30, windowSeconds: 300 }
const mail: Limit = { name: 'auth.mail', max: 20, windowSeconds: 3600 }

/** Per-client limits on the Better Auth routes that check a secret or send mail. */
const limits: Record<string, Limit> = {
  '/sign-in/email': credentials,
  '/sign-up/email': credentials,
  '/sign-in/social': credentials,
  '/native/google': credentials,
  '/native/google/exchange': credentials,
  '/change-password': credentials,
  '/verify-password': credentials,
  '/verify-email': links,
  '/reset-password': links,
  '/request-password-reset': mail,
  '/send-verification-email': mail,
  '/change-email': mail,
}

/**
 * Mounts Better Auth, which serves every route under /api/auth except `/providers`. Errors here
 * use its format, `{ code, message }`, so the client handles one shape for the whole prefix.
 */
export function authRoutes() {
  const app = new Hono<AppEnv>()

  // Lets the client leave out Google sign-in where it is not configured.
  app.get('/providers', c => c.json({ google: Boolean(c.var.deps.env.GOOGLE_CLIENT_ID && c.var.deps.env.GOOGLE_CLIENT_SECRET) }))

  app.on(['GET', 'POST'], '/*', async c => {
    const { auth, db } = c.var.deps
    // The path exactly as Better Auth's router will read it, so a limit cannot be spelled around.
    const path = new URL(c.req.raw.url).pathname.slice(BASE_PATH.length)

    const limit = limits[path]
    const retryAfterSeconds = limit ? await take(db, limit, c.var.clientIp) : null
    if (retryAfterSeconds !== null) {
      c.header('Retry-After', String(retryAfterSeconds))
      return c.json({ code: 'RATE_LIMITED', message: 'Too many attempts. Please wait and try again.' }, 429)
    }
    // A ban also stops sessions that already exist. Signing out stays possible.
    if (path !== '/sign-out' && (await readSession(auth, c.req.raw.headers))?.banned) return c.json(BANNED, 403)

    const request = new Request(c.req.raw)
    request.headers.set(CLIENT_IP_HEADER, c.var.clientIp)
    return auth.handler(request)
  })

  return app
}
