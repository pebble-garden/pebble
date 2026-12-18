import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/event-picks`. */
export function eventPicksRoutes() {
  return new Hono<AppEnv>()
}
