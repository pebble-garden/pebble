import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/garden`. */
export function gardenRoutes() {
  return new Hono<AppEnv>()
}
