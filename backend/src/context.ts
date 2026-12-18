import type { Auth } from './auth/auth.js'
import type { Db } from './db/index.js'
import type { Env } from './env.js'
import type { Jobs } from './jobs/runner.js'
import type { Geocoder } from './locations/geocoder.js'
import type { Mailer } from './mail/mailer.js'
import type { Realtime } from './realtime/hub.js'
import type { Storage } from './storage/storage.js'

/** Long-lived dependencies shared by every request handler. */
export interface Deps {
  env: Env
  db: Db
  mailer: Mailer
  realtime: Realtime
  storage: Storage
  auth: Auth
  jobs: Jobs
  geocoder: Geocoder
}

export interface AuthedUser {
  id: string
  sessionId: string
}

/** Hono environment: per-request variables set by middleware. */
export interface AppEnv {
  Variables: {
    deps: Deps
    requestId: string
    clientIp: string
    user: AuthedUser
  }
}
