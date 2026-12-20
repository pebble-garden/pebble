import { accountJobs } from '../account/jobs.js'
import { pruneAuth } from '../auth/store.js'
import { blocksJobs } from '../blocks/jobs.js'
import { connectionsJobs } from '../connections/jobs.js'
import type { Deps } from '../context.js'
import { conversationsJobs } from '../conversations/jobs.js'
import { datingJobs } from '../dating/jobs.js'
import { eventPicksJobs } from '../event-picks/jobs.js'
import { eventsJobs } from '../events/jobs.js'
import { friendsJobs } from '../friends/jobs.js'
import { gardenJobs } from '../garden/jobs.js'
import { pruneIdempotencyKeys } from '../http/idempotency.js'
import { pruneRateLimits } from '../http/rate-limit.js'
import { locationsJobs } from '../locations/jobs.js'
import { photosJobs } from '../photos/jobs.js'
import { profileJobs } from '../profile/jobs.js'
import { pushJobs } from '../push/jobs.js'
import { reportsJobs } from '../reports/jobs.js'
import { scheduleJobs } from '../schedule/jobs.js'
import { settingsJobs } from '../settings/jobs.js'
import { usageJobs } from '../usage/jobs.js'
import type { ModuleJobs } from './runner.js'

/** Housekeeping for the tables no feature module owns. */
function platformJobs({ db }: Deps): ModuleJobs {
  return {
    scheduled: [
      { name: 'auth-prune', cron: '17 * * * *', run: () => pruneAuth(db) },
      { name: 'rate-limit-prune', cron: '43 3 * * *', run: () => pruneRateLimits(db) },
      { name: 'idempotency-prune', cron: '11 4 * * *', run: () => pruneIdempotencyKeys(db) },
    ],
  }
}

const modules: ((deps: Deps) => ModuleJobs)[] = [
  platformJobs,
  accountJobs,
  profileJobs,
  photosJobs,
  settingsJobs,
  gardenJobs,
  usageJobs,
  blocksJobs,
  reportsJobs,
  locationsJobs,
  friendsJobs,
  datingJobs,
  scheduleJobs,
  connectionsJobs,
  conversationsJobs,
  eventsJobs,
  eventPicksJobs,
  pushJobs,
]

/** Every module's jobs. The server starts all of them; the test harness starts the queued ones. */
export function allJobs(deps: Deps): ModuleJobs[] {
  return modules.map(jobs => jobs(deps))
}
