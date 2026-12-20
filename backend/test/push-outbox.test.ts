import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { notifyUser } from '../src/push/outbox.js'
import { pushOutbox } from '../src/push/schema.js'
import { createFixtures } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)
const queued = () => h.db.select({ userId: pushOutbox.userId, kind: pushOutbox.kind, ref: pushOutbox.ref }).from(pushOutbox).orderBy(pushOutbox.id)

describe('notifyUser', () => {
  it('queues a notification for a user who has a device', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'connection_request' })).toBe(true)
    expect(await queued()).toEqual([{ userId: to.id, kind: 'connection_request', ref: '' }])
  })

  it('queues nothing for a user without a device', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(from)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'connection_request' })).toBe(false)
    expect(await queued()).toEqual([])
  })

  it('queues nothing across a block, whoever placed it', async () => {
    const [to, from, other] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.device(to)
    await f.device(from)
    await f.block(to, from)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'connection_accepted' })).toBe(false)
    expect(await notifyUser(h.db, from.id, to.id, { kind: 'connection_accepted' })).toBe(false)
    expect(await notifyUser(h.db, to.id, other.id, { kind: 'connection_accepted' })).toBe(true)
  })

  it('keeps one waiting notification per kind and subject', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId: first })).toBe(true)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId: first })).toBe(false)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId: second })).toBe(true)
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'connection_request' })).toBe(true)
    expect(await queued()).toEqual([
      { userId: to.id, kind: 'message', ref: first }, { userId: to.id, kind: 'message', ref: second }, { userId: to.id, kind: 'connection_request', ref: '' },
    ])
  })

  it('queues again once the earlier one has been sent', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    await notifyUser(h.db, to.id, from.id, { kind: 'connection_request' })
    await h.db.update(pushOutbox).set({ sentAt: sql`now()` }).where(eq(pushOutbox.userId, to.id))
    expect(await notifyUser(h.db, to.id, from.id, { kind: 'connection_request' })).toBe(true)
    expect(await queued()).toHaveLength(2)
  })

  it('queues nothing when the transaction that asked rolls back', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    await expect(h.db.transaction(async tx => {
      await notifyUser(tx, to.id, from.id, { kind: 'connection_request' })
      throw new Error('abort')
    })).rejects.toThrow('abort')
    expect(await queued()).toEqual([])
  })
})
