import type { Handler, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { matchedRoutes } from 'hono/route'
import type { AppEnv } from '../context.js'
import { ApiError } from './errors.js'

const DEFAULT_BYTES = 64 * 1024
const larger = new WeakMap<Handler | MiddlewareHandler, number>()

/**
 * Put in front of a route that takes a body larger than the 64 KiB every other route allows:
 * `app.post('/', requireUser, largerBody(12 * 1024 * 1024), handler)`.
 */
export function largerBody(maxBytes: number) {
  const marker = createMiddleware<AppEnv>((_c, next) => next())
  larger.set(marker, maxBytes)
  return marker
}

/**
 * Refuses a request whose body is larger than its route allows with 413 `payload_too_large`,
 * before any of it is parsed. Registered once in `app.ts`, ahead of every route.
 */
export const limitBody = createMiddleware<AppEnv>((c, next) => {
  const maxSize = Math.max(DEFAULT_BYTES, ...matchedRoutes(c).map(route => larger.get(route.handler) ?? 0))
  return bodyLimit({
    maxSize,
    onError: () => { throw new ApiError(413, 'payload_too_large', 'The request is too large.') },
  })(c, next)
})
