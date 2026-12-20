import type { Deps } from '../context.js'
import type { ModuleJobs } from '../jobs/runner.js'
import { lookUpPhotos } from './sbengaged-photos.js'
import { syncEvents } from './sbengaged-sync.js'

/**
 * This module's scheduled jobs: the hourly read of SB Engaged's calendar and, every five
 * minutes, a round of poster lookups. Both leave SB Engaged alone when it has asked for that.
 */
export function eventsJobs({ db }: Deps): ModuleJobs {
  return {
    scheduled: [
      {
        name: 'events-sync',
        cron: '17 * * * *',
        async run() {
          const result = await syncEvents(db)
          if (result.status === 'failed') console.error(`[events] sync ${result.runId} failed: ${result.code}`)
        },
      },
      {
        name: 'events-photo-lookups',
        cron: '*/5 * * * *',
        async run() {
          await lookUpPhotos(db)
        },
      },
    ],
  }
}
