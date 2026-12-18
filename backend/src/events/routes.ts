import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/events`. */
export function eventsRoutes() {
  return new Hono<AppEnv>()
}
