import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/blocks`. */
export function blocksRoutes() {
  return new Hono<AppEnv>()
}
