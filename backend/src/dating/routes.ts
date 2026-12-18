import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/dating`. */
export function datingRoutes() {
  return new Hono<AppEnv>()
}
