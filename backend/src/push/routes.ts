import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/push`. */
export function pushRoutes() {
  return new Hono<AppEnv>()
}
