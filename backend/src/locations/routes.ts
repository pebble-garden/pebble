import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/locations`. */
export function locationsRoutes() {
  return new Hono<AppEnv>()
}
