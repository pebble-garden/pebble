import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/conversations`. */
export function conversationsRoutes() {
  return new Hono<AppEnv>()
}
