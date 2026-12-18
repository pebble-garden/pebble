import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/account`. */
export function accountRoutes() {
  return new Hono<AppEnv>()
}
