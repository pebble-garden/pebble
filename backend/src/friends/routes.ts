import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/friends`. */
export function friendsRoutes() {
  return new Hono<AppEnv>()
}
