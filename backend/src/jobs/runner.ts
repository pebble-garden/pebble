import { PgBoss } from 'pg-boss'

export interface ScheduledJob {
  name: string
  /** Five-field cron expression, evaluated in UTC. */
  cron: string
  run(): Promise<void>
}

/**
 * Postgres-backed scheduler (replaces pg_cron + edge functions). Each scheduled job runs on at
 * most one instance per tick; failures are logged and retried at the next tick.
 */
export async function startJobs(databaseUrl: string, jobs: ScheduledJob[], log: (line: string) => void = console.log) {
  const boss = new PgBoss({ connectionString: databaseUrl, schema: 'pgboss' })
  boss.on('error', error => log(`[jobs] ${error instanceof Error ? error.message : String(error)}`))
  await boss.start()
  for (const job of jobs) {
    await boss.createQueue(job.name)
    await boss.schedule(job.name, job.cron)
    await boss.work(job.name, async () => {
      const started = Date.now()
      try {
        await job.run()
      } catch (error) {
        log(`[jobs] ${job.name} failed: ${error instanceof Error ? error.stack : String(error)}`)
        throw error
      }
      log(`[jobs] ${job.name} done in ${Date.now() - started} ms`)
    })
  }
  return { stop: () => boss.stop({ graceful: true }) }
}
