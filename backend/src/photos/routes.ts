import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/photos`. */
export function photosRoutes() {
  return new Hono<AppEnv>()
}
