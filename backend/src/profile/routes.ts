import { Hono } from 'hono'
import type { AppEnv } from '../context.js'

/** Mounted at `/api/profile`: the signed-in user's own profile. */
export function profileRoutes() {
  return new Hono<AppEnv>()
}

/** Mounted at `/api/profiles`: other people's profiles, by user id. */
export function profilesRoutes() {
  return new Hono<AppEnv>()
}
