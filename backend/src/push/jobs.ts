import type { Deps } from '../context.js'
import type { ModuleJobs } from '../jobs/runner.js'
import { dispatch } from './dispatcher.js'
import { fcmSender, readServiceAccount } from './fcm.js'

/**
 * This module's scheduled job: every minute, a round of the dispatcher. Without
 * `FCM_SERVICE_ACCOUNT_JSON` there is nothing to send with, and a round only deletes old
 * notifications.
 */
export function pushJobs({ db, env }: Deps): ModuleJobs {
  const sender = env.FCM_SERVICE_ACCOUNT_JSON ? fcmSender(readServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON)) : null
  return {
    scheduled: [{
      name: 'push-dispatch',
      cron: '* * * * *',
      async run() {
        const { retried, dropped, failures } = await dispatch(db, sender)
        if (failures.length > 0) console.error(`[push] ${retried} to try again, ${dropped} given up: ${failures.join('; ')}`)
      },
    }],
  }
}
