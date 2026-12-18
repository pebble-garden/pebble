import { sql } from 'drizzle-orm'
import { fromDrizzle, PgBoss } from 'pg-boss'
import type { z } from 'zod'
import type { Queryable } from '../db/index.js'

/** Work that runs on a schedule, on at most one instance per tick. */
export interface ScheduledJob {
  name: string
  /** Five-field cron expression, evaluated in UTC. */
  cron: string
  run(): Promise<void>
}

/** A kind of work that is queued with a payload: its queue's name and the payload's shape. */
export interface QueuedJob<P extends object> {
  name: string
  payload: z.ZodType<P>
}

export function queuedJob<P extends object>(name: string, payload: z.ZodType<P>): QueuedJob<P> {
  return { name, payload }
}

/** What runs one kind of queued job. A handler that throws is retried with a growing delay. */
export interface JobHandler {
  name: string
  run(payload: unknown): Promise<void>
}

export function handle<P extends object>(job: QueuedJob<P>, run: (payload: P) => Promise<void>): JobHandler {
  return { name: job.name, run: payload => run(job.payload.parse(payload)) }
}

/** The jobs one module contributes. */
export interface ModuleJobs {
  scheduled?: ScheduledJob[]
  queued?: JobHandler[]
}

/** How services queue work. */
export interface Jobs {
  /**
   * Queues `job` to run soon, or after `delaySeconds`. Pass the open transaction: the job is then
   * stored with the transaction's other writes, so it runs if and only if the transaction commits.
   */
  enqueue<P extends object>(db: Queryable, job: QueuedJob<P>, payload: P, options?: { delaySeconds?: number }): Promise<void>
}

export interface JobRunner extends Jobs {
  /** Connects, then creates the queues, schedules and workers for `modules`. */
  start(modules: ModuleJobs[]): Promise<void>
  /**
   * Runs every queued job that is ready, including the jobs those jobs queue, and resolves when
   * none is left. Returns how many ran and how many of them failed. For tests.
   */
  drain(): Promise<{ processed: number, failed: number }>
  /** Deletes every queued job. For tests. */
  clear(): Promise<void>
  stop(): Promise<void>
}

export interface JobRunnerOptions {
  log?: (line: string) => void
  /** Whether cron schedules fire on this instance. Off in tests. */
  schedules?: boolean
  /** How often an idle worker looks for work. Tests set it high so that jobs run only in `drain`. */
  pollingIntervalSeconds?: number
}

// A failed job is tried again up to five times, a few seconds apart at first and then doubling.
const RETRY = { retryLimit: 5, retryDelay: 5, retryBackoff: true, retryDelayMax: 600 }

/**
 * Postgres-backed cron and queue (pg-boss, in its own `pgboss` schema). A scheduled job runs on
 * at most one instance per tick, and a queued job on one instance at a time.
 */
export function createJobRunner(databaseUrl: string, options: JobRunnerOptions = {}): JobRunner {
  const log = options.log ?? console.log
  const schedules = options.schedules ?? true
  const boss = new PgBoss({ connectionString: databaseUrl, schema: 'pgboss', schedule: schedules, supervise: schedules })
  boss.on('error', error => log(`[jobs] ${error instanceof Error ? error.message : String(error)}`))

  async function timed(name: string, run: () => Promise<void>) {
    const started = Date.now()
    try {
      await run()
    } catch (error) {
      log(`[jobs] ${name} failed: ${error instanceof Error ? error.stack : String(error)}`)
      throw error
    }
    log(`[jobs] ${name} done in ${Date.now() - started} ms`)
  }

  return {
    async start(modules) {
      await boss.start()
      for (const job of modules.flatMap(module => module.queued ?? [])) {
        await boss.createQueue(job.name, RETRY)
        await boss.work<unknown>(job.name, { pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 }, async queued => {
          for (const { data } of queued) await timed(job.name, () => job.run(data))
        })
      }
      if (!schedules) return
      for (const job of modules.flatMap(module => module.scheduled ?? [])) {
        await boss.createQueue(job.name)
        await boss.schedule(job.name, job.cron)
        await boss.work(job.name, () => timed(job.name, job.run))
      }
    },
    async enqueue(db, job, payload, enqueueOptions = {}) {
      await boss.send(job.name, job.payload.parse(payload), { db: fromDrizzle(db, sql), startAfter: enqueueOptions.delaySeconds })
    },
    async drain() {
      const { processed, failed } = await boss.drain()
      return { processed, failed }
    },
    async clear() {
      await boss.deleteAllJobs()
    },
    stop: () => boss.stop({ graceful: true }),
  }
}
