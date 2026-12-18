import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/connections`. */
export function connectionsRoutes() {
  return new Hono<AppEnv>()
}
