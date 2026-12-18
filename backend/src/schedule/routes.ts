import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/schedule`. */
export function scheduleRoutes() {
  return new Hono<AppEnv>()
}
