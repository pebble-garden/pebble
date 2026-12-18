import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/settings`. */
export function settingsRoutes() {
  return new Hono<AppEnv>()
}
