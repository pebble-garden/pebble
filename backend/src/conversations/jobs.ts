import type { ModuleJobs } from '../jobs/runner.js'

/** This module's scheduled and queued jobs. `src/jobs/registry.ts` calls it with `Deps`. */
export function conversationsJobs(): ModuleJobs {
  return {}
}
