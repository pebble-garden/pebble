import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/usage`. */
export function usageRoutes() {
  return new Hono<AppEnv>()
}
