import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/reports`. */
export function reportsRoutes() {
  return new Hono<AppEnv>()
}
