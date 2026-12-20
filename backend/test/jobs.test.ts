import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { handle, queuedJob } from '../src/jobs/runner.js'
import { createHarness } from './harness.js'

const h = createHarness()

const ran: string[] = []
const note = queuedJob('test-note', z.object({ text: z.string() }))
const countdown = queuedJob('test-countdown', z.object({ left: z.number().int() }))
const broken = queuedJob('test-broken', z.object({}))

beforeAll(() => h.jobs.start([{
  queued: [
    handle(note, async ({ text }) => { ran.push(text) }),
    handle(countdown, async ({ left }) => {
      ran.push(`countdown ${left}`)
      if (left > 0) await h.jobs.enqueue(h.db, countdown, { left: left - 1 })
    }),
    handle(broken, async () => { throw new Error('broken on purpose') }),
  ],
}]))
beforeEach(() => { ran.length = 0 })

describe('queued jobs', () => {
  it('run with their payload when the queue is drained, and not before', async () => {
    await h.jobs.enqueue(h.db, note, { text: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(ran).toEqual([])

    expect(await h.jobs.drain()).toEqual({ processed: 1, failed: 0 })
    expect(ran).toEqual(['hello'])
    expect(await h.jobs.drain()).toEqual({ processed: 0, failed: 0 })
  })

  it('run only if the transaction that queued them commits', async () => {
    await expect(h.db.transaction(async tx => {
      await h.jobs.enqueue(tx, note, { text: 'rolled back' })
      throw new Error('abort')
    })).rejects.toThrow('abort')
    await h.db.transaction(tx => h.jobs.enqueue(tx, note, { text: 'committed' }))

    expect(await h.jobs.drain()).toEqual({ processed: 1, failed: 0 })
    expect(ran).toEqual(['committed'])
  })

  it('run the jobs they queue in the same drain', async () => {
    await h.jobs.enqueue(h.db, countdown, { left: 2 })
    expect(await h.jobs.drain()).toEqual({ processed: 3, failed: 0 })
    expect(ran).toEqual(['countdown 2', 'countdown 1', 'countdown 0'])
  })

  it('wait for their delay', async () => {
    await h.jobs.enqueue(h.db, note, { text: 'later' }, { delaySeconds: 60 })
    expect(await h.jobs.drain()).toEqual({ processed: 0, failed: 0 })
    expect(ran).toEqual([])
  })

  it('are counted as failed when the handler throws, and retried later rather than at once', async () => {
    await h.jobs.enqueue(h.db, broken, {})
    expect(await h.jobs.drain()).toEqual({ processed: 1, failed: 1 })
    expect(await h.jobs.drain()).toEqual({ processed: 0, failed: 0 })
  })

  it('are refused when the payload does not fit the job', async () => {
    await expect(h.jobs.enqueue(h.db, note, { text: 7 } as never)).rejects.toThrow()
    expect(await h.jobs.drain()).toEqual({ processed: 0, failed: 0 })
  })

  it('do not carry over from one test to the next', async () => {
    expect(await h.jobs.drain()).toEqual({ processed: 0, failed: 0 })
  })
})
