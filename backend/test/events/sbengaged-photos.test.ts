import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { eventPhotoLookups, eventSources, events } from '../../src/events/schema.js'
import { lookUpPhotos } from '../../src/events/sbengaged-photos.js'
import type { Network } from '../../src/events/sbengaged-source.js'
import { syncEvents } from '../../src/events/sbengaged-sync.js'
import { createHarness } from '../harness.js'
import { askedExternalId, posterResponse } from './sbengaged.js'

const h = createHarness()

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The first instant of a five-minute slot. */
const start = new Date('2026-11-16T12:00:00.000Z')
const at = (milliseconds: number) => new Date(start.getTime() + milliseconds)
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const posterOf = (externalId: string) => `https://sbengaged.stonybrook.edu/upload/stonybrook/2026/${externalId}.png`

/** A clock that only the test moves: by hand, and by each pause between two lookups. */
function clockAt(time = start) {
  let current = time.getTime()
  return {
    now: () => new Date(current),
    advance(milliseconds: number) {
      current += milliseconds
    },
    pause: vi.fn(async (milliseconds: number) => {
      current += milliseconds
    }),
  }
}

/** SB Engaged answering every lookup, by default with a poster named after the event. */
const answering = (answer: (externalId: string) => Response = id => posterResponse(id, posterOf(id))) =>
  vi.fn<Network>().mockImplementation(async (_url, init) => answer(askedExternalId(init)))
const asked = (network: ReturnType<typeof answering>) => network.mock.calls.map(call => askedExternalId(call[1]))

let nextId = 0
/** An SB Engaged event five days ahead with a lookup that is due, unless told otherwise. */
async function queued(values: { event?: Partial<typeof events.$inferInsert>, lookup?: Partial<typeof eventPhotoLookups.$inferInsert> } = {}) {
  const n = ++nextId
  const [event] = await h.db.insert(events)
    .values({ id: uuid(n), title: `Event ${n}`, source: 'sbengaged', externalId: String(1000 + n), startsAt: at(5 * DAY), ...values.event })
    .returning()
  await h.db.insert(eventPhotoLookups).values({ eventId: event!.id, nextAttemptAt: at(-MINUTE), ...values.lookup })
  return event!
}

const eventNow = async (id: string) => (await h.db.select().from(events).where(eq(events.id, id)))[0]!
const lookupOf = async (id: string) => (await h.db.select().from(eventPhotoLookups).where(eq(eventPhotoLookups.eventId, id)))[0]!

describe('lookUpPhotos', () => {
  it('looks up ten posters a round, a second apart, and stores what it finds', async () => {
    const queue = []
    for (let n = 0; n < 12; n++) queue.push(await queued())
    const clock = clockAt()
    const network = answering()

    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'idle', processed: 10 })

    expect(asked(network)).toEqual(queue.slice(0, 10).map(event => event.externalId))
    expect(clock.pause.mock.calls).toEqual(Array.from({ length: 9 }, () => [1000]))
    for (const [index, event] of queue.slice(0, 10).entries()) {
      const lookedUp = at(index * SECOND)
      expect(await eventNow(event.id)).toMatchObject({ imageUrl: posterOf(event.externalId), detailsSyncedAt: lookedUp })
      expect(await lookupOf(event.id)).toMatchObject({
        outcome: 'photo', checkedAt: lookedUp, nextAttemptAt: new Date(lookedUp.getTime() + 24 * HOUR), attempts: 1, failures: 0, lastHttpStatus: 200,
      })
    }
    for (const event of queue.slice(10)) {
      expect(await eventNow(event.id)).toMatchObject({ imageUrl: null, detailsSyncedAt: null })
      expect(await lookupOf(event.id)).toMatchObject({ outcome: 'pending', nextAttemptAt: at(-MINUTE), attempts: 0 })
    }
  })

  it('does nothing when no lookup is due', async () => {
    await queued({ lookup: { nextAttemptAt: at(MINUTE) } })
    const network = answering()

    expect(await lookUpPhotos(h.db, { network, ...clockAt() })).toEqual({ state: 'idle', processed: 0 })
    expect(network).not.toHaveBeenCalled()
  })

  it('takes events about to start first, then those never looked up, then the longest due', async () => {
    const laterNever = await queued({ event: { startsAt: at(10 * DAY) } })
    const soonChecked = await queued({ event: { startsAt: at(DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'no_photo' } })
    const soonNever = await queued({ event: { startsAt: at(DAY) } })
    const laterDueSecond = await queued({ event: { startsAt: at(10 * DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo', nextAttemptAt: at(-HOUR) } })
    const laterDueFirst = await queued({ event: { startsAt: at(10 * DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo', nextAttemptAt: at(-2 * HOUR) } })
    const laterStartsFirst = await queued({ event: { startsAt: at(9 * DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo', nextAttemptAt: at(-HOUR) } })
    const network = answering()

    await lookUpPhotos(h.db, { network, ...clockAt() })

    expect(asked(network)).toEqual([soonNever, soonChecked, laterNever, laterDueFirst, laterStartsFirst, laterDueSecond].map(event => event.externalId))
  })

  it('looks up only SB Engaged events that are on or still to come', async () => {
    const upcoming = await queued()
    const underWay = await queued({ event: { startsAt: at(-HOUR), endsAt: at(HOUR) } })
    const rescheduled = await queued({ event: { status: 'rescheduled' } })
    await queued({ event: { status: 'cancelled' } })
    await queued({ event: { status: 'inactive' } })
    await queued({ event: { startsAt: at(-2 * HOUR), endsAt: at(-HOUR) } })
    await queued({ event: { startsAt: at(-HOUR) } })
    await queued({ event: { source: 'elsewhere' } })
    const network = answering()

    expect(await lookUpPhotos(h.db, { network, ...clockAt() })).toEqual({ state: 'idle', processed: 3 })
    expect(asked(network).sort()).toEqual([upcoming, underWay, rescheduled].map(event => event.externalId).sort())
  })

  it('checks the poster of an event about to start again after six hours, and any other after a day', async () => {
    const soon = await queued({ event: { startsAt: at(2 * DAY) } })
    const later = await queued({ event: { startsAt: at(2 * DAY + MINUTE) } })
    const soonWithout = await queued({ event: { startsAt: at(DAY) } })
    const clock = clockAt()

    await lookUpPhotos(h.db, { network: answering(id => posterResponse(id, id === soonWithout.externalId ? null : posterOf(id))), ...clock })

    // The round takes them by start: the one without a poster, then `soon`, then `later`.
    expect(await lookupOf(soonWithout.id)).toMatchObject({ outcome: 'no_photo', nextAttemptAt: at(24 * HOUR) })
    expect(await lookupOf(soon.id)).toMatchObject({ outcome: 'photo', nextAttemptAt: at(SECOND + 6 * HOUR) })
    expect(await lookupOf(later.id)).toMatchObject({ outcome: 'photo', nextAttemptAt: at(2 * SECOND + 24 * HOUR) })
  })

  it('keeps the poster an event has when SB Engaged names none', async () => {
    const event = await queued({ event: { imageUrl: 'https://images.example.test/old.png', detailsSyncedAt: at(-DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo', attempts: 3 } })

    await lookUpPhotos(h.db, { network: answering(id => posterResponse(id, null)), ...clockAt() })

    expect(await eventNow(event.id)).toMatchObject({ imageUrl: 'https://images.example.test/old.png', detailsSyncedAt: start })
    expect(await lookupOf(event.id)).toMatchObject({ outcome: 'no_photo', checkedAt: start, nextAttemptAt: at(24 * HOUR), attempts: 4, failures: 0 })
  })

  it('replaces the poster when SB Engaged names another', async () => {
    const event = await queued({ event: { imageUrl: 'https://images.example.test/old.png', detailsSyncedAt: at(-DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo', failures: 2 } })

    await lookUpPhotos(h.db, { network: answering(), ...clockAt() })

    expect(await eventNow(event.id)).toMatchObject({ imageUrl: posterOf(event.externalId), detailsSyncedAt: start })
    expect(await lookupOf(event.id)).toMatchObject({ outcome: 'photo', failures: 0 })
  })

  it('waits a day before asking again about an event SB Engaged no longer shows', async () => {
    const event = await queued({ event: { imageUrl: 'https://images.example.test/old.png', detailsSyncedAt: at(-DAY) }, lookup: { checkedAt: at(-DAY), outcome: 'photo' } })
    const gone = () => new Response(JSON.stringify({ errors: [{ extensions: { code: 'EVENT_NOT_AVAILABLE' } }], data: { event: null } }))

    expect(await lookUpPhotos(h.db, { network: answering(gone), ...clockAt() })).toEqual({ state: 'idle', processed: 1 })

    expect(await eventNow(event.id)).toMatchObject({ imageUrl: 'https://images.example.test/old.png', detailsSyncedAt: at(-DAY) })
    expect(await lookupOf(event.id)).toMatchObject({ outcome: 'unavailable', checkedAt: at(-DAY), nextAttemptAt: at(24 * HOUR), attempts: 1, failures: 1, lastHttpStatus: 200 })
  })

  it('waits longer after each failure in a row', async () => {
    const first = await queued()
    const fourth = await queued({ lookup: { failures: 3 } })
    const tenth = await queued({ lookup: { failures: 9 } })
    const network = vi.fn<Network>()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockResolvedValueOnce(new Response('not json'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))

    expect(await lookUpPhotos(h.db, { network, ...clockAt(), random: () => 0.5 })).toEqual({ state: 'partial', processed: 3 })

    expect(await eventNow(first.id)).toMatchObject({ imageUrl: null, detailsSyncedAt: null })
    expect(await lookupOf(first.id)).toMatchObject({ outcome: 'failed', checkedAt: null, nextAttemptAt: at((60 + 15) * SECOND), attempts: 1, failures: 1, lastHttpStatus: 500 })
    expect(await lookupOf(fourth.id)).toMatchObject({ outcome: 'failed', nextAttemptAt: at(SECOND + (480 + 15) * SECOND), failures: 4, lastHttpStatus: 200 })
    expect(await lookupOf(tenth.id)).toMatchObject({ outcome: 'failed', nextAttemptAt: at(2 * SECOND + (15360 + 15) * SECOND), failures: 10, lastHttpStatus: null })
  })

  it('ends a round at its third failure and leaves the rest to come due again', async () => {
    const queue = []
    for (let n = 0; n < 5; n++) queue.push(await queued())
    const failing = answering(() => new Response('', { status: 500 }))
    const clock = clockAt()

    expect(await lookUpPhotos(h.db, { network: failing, ...clock })).toEqual({ state: 'partial', processed: 3 })
    expect(failing).toHaveBeenCalledTimes(3)
    for (const event of queue.slice(3)) expect(await lookupOf(event.id)).toMatchObject({ outcome: 'pending', nextAttemptAt: at(2 * MINUTE), attempts: 0, failures: 0 })

    clock.advance(5 * MINUTE)
    const network = answering()
    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'idle', processed: 5 })
    expect(asked(network)).toEqual(expect.arrayContaining(queue.slice(3).map(event => event.externalId)))
  })

  it('counts a failure among answers without ending the round', async () => {
    for (let n = 0; n < 4; n++) await queued()
    const network = vi.fn<Network>()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockImplementation(async (_url, init) => posterResponse(askedExternalId(init), null))

    expect(await lookUpPhotos(h.db, { network, ...clockAt() })).toEqual({ state: 'partial', processed: 4 })
  })

  it('stops at once when SB Engaged asks to be left alone, and nothing asks it again until then', async () => {
    const queue = [await queued(), await queued(), await queued()]
    const network = vi.fn<Network>()
      .mockResolvedValueOnce(posterResponse(queue[0]!.externalId, null))
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '7200' } }))
    const clock = clockAt()

    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'cooldown', processed: 2 })

    expect(network).toHaveBeenCalledTimes(2)
    const limitedAt = at(SECOND)
    expect(await h.db.select().from(eventSources)).toMatchObject([{ source: 'sbengaged', cooldownUntil: new Date(limitedAt.getTime() + 7200 * SECOND) }])
    expect(await lookupOf(queue[1]!.id)).toMatchObject({
      outcome: 'rate_limited', checkedAt: null, nextAttemptAt: new Date(limitedAt.getTime() + 7200 * SECOND), attempts: 1, failures: 1, lastHttpStatus: 429,
    })
    expect(await lookupOf(queue[2]!.id)).toMatchObject({ outcome: 'pending', attempts: 0 })

    clock.advance(5 * MINUTE)
    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'cooldown', processed: 0 })
    expect(await syncEvents(h.db, { network, now: clock.now() })).toEqual({ status: 'cooldown' })
    expect(network).toHaveBeenCalledTimes(2)

    clock.advance(2 * HOUR)
    expect(await lookUpPhotos(h.db, { network: answering(), ...clock })).toEqual({ state: 'idle', processed: 2 })
  })

  it('stays away for at least an hour after a refusal', async () => {
    await queued()
    const refused = answering(() => new Response('', { status: 403 }))

    expect(await lookUpPhotos(h.db, { network: refused, ...clockAt() })).toEqual({ state: 'cooldown', processed: 1 })
    expect(await h.db.select().from(eventSources)).toMatchObject([{ cooldownUntil: at(HOUR) }])
  })

  it('starts no lookup once a round has lasted fifty seconds', async () => {
    for (let n = 0; n < 6; n++) await queued()
    const clock = clockAt()
    const slow = vi.fn<Network>().mockImplementation(async (_url, init) => {
      clock.advance(20 * SECOND)
      return posterResponse(askedExternalId(init), null)
    })

    expect(await lookUpPhotos(h.db, { network: slow, ...clock })).toEqual({ state: 'idle', processed: 3 })
  })

  it('runs one round in a five-minute slot of the clock, however often it is started', async () => {
    await queued()
    const clock = clockAt(at(17 * SECOND))
    const network = answering()
    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'idle', processed: 1 })

    await queued()
    clock.advance(4 * MINUTE + 42 * SECOND)
    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'busy', processed: 0 })
    expect(network).toHaveBeenCalledTimes(1)

    clock.advance(SECOND)
    expect(await lookUpPhotos(h.db, { network, ...clock })).toEqual({ state: 'idle', processed: 1 })
    expect(network).toHaveBeenCalledTimes(2)
  })

  it('runs one round when two instances start the same one', async () => {
    const queue = [await queued(), await queued(), await queued(), await queued()]
    const network = answering()

    const rounds = await Promise.all([lookUpPhotos(h.db, { network, ...clockAt() }), lookUpPhotos(h.db, { network, ...clockAt() })])

    expect(rounds.map(round => round.state).sort()).toEqual(['busy', 'idle'])
    expect(asked(network)).toEqual(queue.map(event => event.externalId))
  })
})
