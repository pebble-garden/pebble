import type { Deps } from '../context.js'
import type { ModuleJobs } from '../jobs/runner.js'
import { purgeLocations } from './service.js'

/** This module's scheduled and queued jobs. `src/jobs/registry.ts` calls it with `Deps`. */
export function locationsJobs({ db }: Deps): ModuleJobs {
  return {
    scheduled: [{ name: 'locations-purge', cron: '*/15 * * * *', run: async () => { await purgeLocations(db) } }],
  }
}
