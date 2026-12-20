import { asc, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { eventPhotoLookups, eventSources, events, ingestionRuns } from '../../src/events/schema.js'
import { coolDown, coolingDown } from '../../src/events/sbengaged-cooldown.js'
import type { Network } from '../../src/events/sbengaged-source.js'
import { syncEvents } from '../../src/events/sbengaged-sync.js'
import { createHarness } from '../harness.js'
import { calendar, calendarResponse, utc, vevent, type FeedEvent } from './sbengaged.js'

const h = createHarness()

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const now = new Date('2026-11-16T12:00:00.000Z')
const later = (milliseconds: number) => new Date(now.getTime() + milliseconds)

/** A source that serves the given events to every request. */
const serving = (feed: FeedEvent[]) => vi.fn<Network>().mockImplementation(async () => calendarResponse(feed))
const sync = (network: Network, at = now) => syncEvents(h.db, { network, now: at })

const stored = () => h.db.select().from(events).orderBy(asc(events.externalId))
const runs = () => h.db.select().from(ingestionRuns).orderBy(asc(ingestionRuns.startedAt))
const lookupOf = async (eventId: string) => (await h.db.select().from(eventPhotoLookups).where(eq(eventPhotoLookups.eventId, eventId)))[0]!
const byExternalId = async (externalId: string) => (await h.db.select().from(events).where(eq(events.externalId, externalId)))[0]!

/** An event already in the table, as an earlier sync left it. */
async function existing(values: Partial<typeof events.$inferInsert> & { externalId: string }) {
  const [row] = await h.db.insert(events).values({ title: `Event ${values.externalId}`, source: 'sbengaged', startsAt: later(DAY), ...values }).returning()
  return row!
}

describe('syncEvents', () => {
  it('stores a month of events from one request for the calendar', async () => {
    const network = serving(Array.from({ length: 205 }, (_, index) => ({ id: index + 1 })))

    const result = await sync(network)

    expect(result).toMatchObject({ status: 'completed' })
    expect(network).toHaveBeenCalledTimes(1)
    const rows = await stored()
    expect(rows).toHaveLength(205)
    expect(rows.every(row => row.source === 'sbengaged' && row.status === 'active' && row.lastSyncedAt?.getTime() === now.getTime())).toBe(true)
    expect(await runs()).toMatchObject([{
      id: (result as { runId: string }).runId, source: 'sbengaged', mode: 'full', status: 'completed', windowStartsAt: now, windowEndsAt: later(30 * DAY),
      requestCount: 1, fetchedCount: 205, acceptedCount: 205, skippedCount: 0, upsertedCount: 205,
      resetCount: 0, missedCount: 0, inactivatedCount: 0, deletedCount: 0, errorSummary: [],
    }])
    expect((await runs())[0]!.finishedAt).toBeInstanceOf(Date)
  })

  it('writes what the calendar says of an event and queues its first poster lookup', async () => {
    await sync(serving([{
      id: 390834, title: 'Open Pit Stop Support Hours', category: 'Drop-in/Open Space', description: 'Drop in to meet with campus resources! ',
      start: '20261201T170000Z', end: '20261201T190000Z', location: 'Student Activities Center, United States',
    }]))

    const [event] = await stored()
    expect(event).toMatchObject({
      title: 'Open Pit Stop Support Hours', description: 'Drop in to meet with campus resources!', category: 'Drop-in/Open Space',
      startsAt: new Date('2026-12-01T17:00:00.000Z'), endsAt: new Date('2026-12-01T19:00:00.000Z'), locationName: 'Student Activities Center, United States',
      address: null, city: null, location: null, imageUrl: null, status: 'active', source: 'sbengaged', externalId: '390834',
      sourceUrl: 'https://sbengaged.stonybrook.edu/rsvp?id=390834', lastSyncedAt: now, missedSyncCount: 0, detailsSyncedAt: null,
    })
    expect(await lookupOf(event!.id)).toMatchObject({ outcome: 'pending', nextAttemptAt: now, checkedAt: null, attempts: 0, failures: 0 })
  })

  it('takes the events of the next thirty days and those under way', async () => {
    await sync(serving([
      { id: 1, title: 'Starts now', start: utc(now), end: utc(later(HOUR)) },
      { id: 2, title: 'Under way', start: utc(later(-5 * DAY)), end: utc(later(5 * DAY)) },
      { id: 3, title: 'Over', start: utc(later(-2 * HOUR)), end: utc(later(-HOUR)) },
      { id: 4, title: 'Started, no end', start: utc(later(-HOUR)), end: null },
      { id: 5, title: 'Last day', start: utc(later(30 * DAY - HOUR)), end: null },
      { id: 6, title: 'Past the window', start: utc(later(30 * DAY)), end: null },
      { id: 7, title: 'Local time', start: '20261201T120000', end: null },
    ]))

    expect((await stored()).map(row => row.title)).toEqual(['Starts now', 'Under way', 'Last day'])
    expect(await runs()).toMatchObject([{ fetchedCount: 3, acceptedCount: 3, upsertedCount: 3 }])
  })

  it('stores a calendar too large for one statement', async () => {
    const network = serving(Array.from({ length: 6500 }, (_, index) => ({ id: index + 1 })))

    expect(await sync(network)).toMatchObject({ status: 'completed' })
    expect(network).toHaveBeenCalledTimes(1)
    expect(await h.db.$count(events)).toBe(6500)
    expect(await h.db.$count(eventPhotoLookups)).toBe(6500)
    expect(await runs()).toMatchObject([{ upsertedCount: 6500 }])
  })

  it('keeps an event\'s id, its poster and the time its poster was looked up', async () => {
    await sync(serving([{ id: 1, title: 'Chess night' }]))
    const first = await byExternalId('1')
    const checked = later(10 * 60 * 1000)
    await h.db.update(events).set({ imageUrl: 'https://sbengaged.stonybrook.edu/upload/poster.png', detailsSyncedAt: checked }).where(eq(events.id, first.id))

    await sync(serving([{ id: 1, title: 'Chess night, moved', start: '20261202T120000Z', end: '20261202T140000Z' }]), later(HOUR))

    expect(await stored()).toMatchObject([{
      id: first.id, title: 'Chess night, moved', startsAt: new Date('2026-12-02T12:00:00.000Z'), lastSyncedAt: later(HOUR),
      imageUrl: 'https://sbengaged.stonybrook.edu/upload/poster.png', detailsSyncedAt: checked,
    }])
  })

  it('queues a poster lookup for an event that has none, by when its poster was last looked up', async () => {
    const checked = later(-HOUR)
    const soonWithPoster = await existing({ externalId: '1', startsAt: later(DAY), imageUrl: 'https://images.example.test/1.png', detailsSyncedAt: checked })
    const laterWithPoster = await existing({ externalId: '2', startsAt: later(3 * DAY), imageUrl: 'https://images.example.test/2.png', detailsSyncedAt: checked })
    const soonWithout = await existing({ externalId: '3', startsAt: later(DAY), detailsSyncedAt: checked })
    const neverChecked = await existing({ externalId: '4', startsAt: later(DAY) })

    await sync(serving([
      { id: 1, start: utc(later(DAY)), end: null }, { id: 2, start: utc(later(3 * DAY)), end: null },
      { id: 3, start: utc(later(DAY)), end: null }, { id: 4, start: utc(later(DAY)), end: null },
    ]))

    expect(await lookupOf(soonWithPoster.id)).toMatchObject({ outcome: 'photo', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + 6 * HOUR) })
    expect(await lookupOf(laterWithPoster.id)).toMatchObject({ outcome: 'photo', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + 24 * HOUR) })
    expect(await lookupOf(soonWithout.id)).toMatchObject({ outcome: 'no_photo', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + 24 * HOUR) })
    expect(await lookupOf(neverChecked.id)).toMatchObject({ outcome: 'pending', checkedAt: null, nextAttemptAt: now })
  })

  it('only ever brings a queued lookup forward, and leaves one that is waiting after a failure', async () => {
    const checked = later(-HOUR)
    const poster = { imageUrl: 'https://images.example.test/poster.png', detailsSyncedAt: checked }
    const drawsNear = await existing({ externalId: '1', startsAt: later(DAY), ...poster })
    const dueSooner = await existing({ externalId: '2', startsAt: later(DAY), ...poster })
    const failing = await existing({ externalId: '3', startsAt: later(DAY), ...poster })
    await h.db.insert(eventPhotoLookups).values([
      { eventId: drawsNear.id, outcome: 'photo', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + 24 * HOUR) },
      { eventId: dueSooner.id, outcome: 'photo', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + HOUR) },
      { eventId: failing.id, outcome: 'failed', checkedAt: checked, nextAttemptAt: new Date(checked.getTime() + 12 * HOUR), failures: 4, attempts: 9 },
    ])

    await sync(serving([1, 2, 3].map(id => ({ id, start: utc(later(DAY)), end: null }))))

    expect(await lookupOf(drawsNear.id)).toMatchObject({ outcome: 'photo', nextAttemptAt: new Date(checked.getTime() + 6 * HOUR) })
    expect(await lookupOf(dueSooner.id)).toMatchObject({ outcome: 'photo', nextAttemptAt: new Date(checked.getTime() + HOUR) })
    expect(await lookupOf(failing.id)).toMatchObject({ outcome: 'failed', nextAttemptAt: new Date(checked.getTime() + 12 * HOUR), failures: 4, attempts: 9 })
  })

  it('takes an event off the directory at the second sync in a row that does not list it, and puts it back when it is listed again', async () => {
    const both = [{ id: 1 }, { id: 2 }]
    await sync(serving(both))

    await sync(serving([{ id: 1 }]), later(HOUR))
    expect(await byExternalId('2')).toMatchObject({ status: 'active', missedSyncCount: 1 })
    expect((await runs())[1]).toMatchObject({ resetCount: 0, missedCount: 1, inactivatedCount: 0 })

    await sync(serving([{ id: 1 }]), later(2 * HOUR))
    expect(await byExternalId('2')).toMatchObject({ status: 'inactive', missedSyncCount: 2 })
    expect(await byExternalId('1')).toMatchObject({ status: 'active', missedSyncCount: 0 })
    expect((await runs())[2]).toMatchObject({ resetCount: 0, missedCount: 1, inactivatedCount: 1 })

    await sync(serving([{ id: 1 }]), later(3 * HOUR))
    expect(await byExternalId('2')).toMatchObject({ status: 'inactive', missedSyncCount: 2 })
    expect((await runs())[3]).toMatchObject({ missedCount: 0, inactivatedCount: 0 })

    await sync(serving(both), later(4 * HOUR))
    expect(await byExternalId('2')).toMatchObject({ status: 'active', missedSyncCount: 0 })
    expect((await runs())[4]).toMatchObject({ resetCount: 1, missedCount: 0, inactivatedCount: 0 })
  })

  it('starts counting again when an event comes back after one miss', async () => {
    await sync(serving([{ id: 1 }, { id: 2 }]))
    await sync(serving([{ id: 1 }]), later(HOUR))
    await sync(serving([{ id: 1 }, { id: 2 }]), later(2 * HOUR))
    await sync(serving([{ id: 1 }]), later(3 * HOUR))

    expect(await byExternalId('2')).toMatchObject({ status: 'active', missedSyncCount: 1 })
  })

  it('counts a miss only for an event of this source that starts in the window and that its source has not settled', async () => {
    await existing({ externalId: '10', title: 'Under way', startsAt: later(-HOUR), endsAt: later(DAY) })
    await existing({ externalId: '11', title: 'Past the window', startsAt: later(31 * DAY) })
    await existing({ externalId: '12', title: 'Other source', source: 'elsewhere' })
    for (const [index, status] of ['cancelled', 'postponed', 'rescheduled'].entries()) await existing({ externalId: String(20 + index), title: status, status })
    await existing({ externalId: '30', title: 'Missing' })

    await sync(serving([{ id: 1 }]))

    const missed = (await stored()).filter(row => row.missedSyncCount > 0).map(row => row.title)
    expect(missed).toEqual(['Missing'])
    expect((await stored()).filter(row => row.externalId >= '20' && row.externalId < '30').map(row => row.status)).toEqual(['cancelled', 'postponed', 'rescheduled'])
  })

  it('deletes events that have been over for more than two days, and their lookups', async () => {
    const longOver = await existing({ externalId: '10', title: 'Long over', startsAt: later(-4 * DAY), endsAt: later(-3 * DAY) })
    await h.db.insert(eventPhotoLookups).values({ eventId: longOver.id })
    await existing({ externalId: '11', title: 'Started long ago, no end', startsAt: later(-3 * DAY) })
    await existing({ externalId: '12', title: 'Over yesterday', startsAt: later(-2 * DAY), endsAt: later(-DAY) })
    await existing({ externalId: '13', title: 'Long, still on', startsAt: later(-9 * DAY), endsAt: later(DAY) })
    await existing({ externalId: '14', title: 'Other source', source: 'elsewhere', startsAt: later(-9 * DAY), endsAt: later(-8 * DAY) })

    await sync(serving([{ id: 1, title: 'Listed' }]))

    expect((await stored()).map(row => row.title)).toEqual(['Listed', 'Over yesterday', 'Long, still on', 'Other source'])
    expect(await h.db.$count(eventPhotoLookups, eq(eventPhotoLookups.eventId, longOver.id))).toBe(0)
    expect(await runs()).toMatchObject([{ deletedCount: 2 }])
  })

  describe('when the calendar cannot be used', () => {
    const whole = calendar([vevent({ id: 1 }), vevent({ id: 2 })])
    const cases: [string, () => Response, object][] = [
      ['a file cut short', () => new Response(whole.slice(0, whole.lastIndexOf('END:VCALENDAR'))), { code: 'incomplete_calendar' }],
      ['an event without an id', () => new Response(whole.replace('URL:https://sbengaged.stonybrook.edu/rsvp?id=2', 'URL:https://sbengaged.stonybrook.edu/rsvp')), { code: 'calendar_event_invalid', reason: 'missing_event_id' }],
      ['an event without a name', () => new Response(whole.replace('SUMMARY;ENCODING=QUOTED-PRINTABLE:Event 2', 'SUMMARY;ENCODING=QUOTED-PRINTABLE:')), { code: 'calendar_event_invalid', reason: 'missing_event_name' }],
      ['no event in the window', () => calendarResponse([{ id: 1, start: '20270601T120000Z', end: null }]), { code: 'empty_calendar_window' }],
      ['two events with one id', () => calendarResponse([{ id: 1 }, { id: 1, title: 'Again' }]), { code: 'duplicate_calendar_events' }],
      ['a server error', () => new Response('', { status: 500 }), { code: 'calendar_unavailable' }],
      ['a redirect to another host', () => new Response('', { status: 302, headers: { location: 'https://other.test/ical/stonybrook/ical_stonybrook.ics' } }), { code: 'calendar_redirect_rejected' }],
    ]

    it.each(cases)('changes nothing after %s', async (_name, response, summary) => {
      const missing = await existing({ externalId: '10', missedSyncCount: 1 })
      const longOver = await existing({ externalId: '11', startsAt: later(-4 * DAY), endsAt: later(-3 * DAY) })
      const network = vi.fn<Network>().mockImplementation(async () => response())

      const result = await sync(network)

      expect(result).toMatchObject({ status: 'failed', code: (summary as { code: string }).code })
      expect(network).toHaveBeenCalledTimes(1)
      expect(await stored()).toEqual([missing, longOver])
      expect(await h.db.$count(eventPhotoLookups)).toBe(0)
      expect(await runs()).toMatchObject([{ status: 'failed', requestCount: 1, acceptedCount: 0, upsertedCount: 0, deletedCount: 0, errorSummary: [summary] }])
      expect((await runs())[0]!.finishedAt).toBeInstanceOf(Date)
    })

    it('rolls every write back when one of them fails, and says nothing of why in the log of runs', async () => {
      const missing = await existing({ externalId: '9000', missedSyncCount: 1 })
      const longOver = await existing({ externalId: '9001', startsAt: later(-4 * DAY), endsAt: later(-3 * DAY) })
      // Postgres stores no text with a zero byte in it, so the second statement of the sync fails.
      const feed = Array.from({ length: 150 }, (_, index) => ({ id: index + 1, title: index === 149 ? 'Broken \u0000 name' : undefined }))

      await expect(sync(serving(feed))).rejects.toThrow()

      expect(await stored()).toEqual([missing, longOver])
      expect(await runs()).toMatchObject([{ status: 'failed', fetchedCount: 150, acceptedCount: 150, upsertedCount: 0, errorSummary: [{ code: 'event_sync_failed' }] }])
    })
  })

  it('follows the calendar to its file host and counts both requests', async () => {
    const network = vi.fn<Network>()
      .mockResolvedValueOnce(new Response('', { status: 302, headers: { location: 'https://static-prod-us-east-1.campusgroups.com:443/ical/stonybrook/ical_stonybrook.ics' } }))
      .mockResolvedValueOnce(calendarResponse([{ id: 1 }]))

    expect(await sync(network)).toMatchObject({ status: 'completed' })
    expect(network).toHaveBeenCalledTimes(2)
    expect(await runs()).toMatchObject([{ status: 'completed', requestCount: 2, upsertedCount: 1 }])
  })

  it('leaves SB Engaged alone for as long as it asks, without a request or a run', async () => {
    const limited = vi.fn<Network>().mockImplementation(async () => new Response('', { status: 429, headers: { 'retry-after': '7200' } }))
    expect(await sync(limited)).toMatchObject({ status: 'failed', code: 'source_rate_limited' })
    expect(await h.db.select().from(eventSources)).toMatchObject([{ source: 'sbengaged', cooldownUntil: later(7200 * 1000) }])
    expect(await runs()).toMatchObject([{ status: 'failed', errorSummary: [{ code: 'source_rate_limited' }] }])

    const network = serving([{ id: 1 }])
    expect(await sync(network, later(HOUR))).toEqual({ status: 'cooldown' })
    expect(await sync(network, later(2 * HOUR - 1))).toEqual({ status: 'cooldown' })
    expect(network).not.toHaveBeenCalled()
    expect(await runs()).toHaveLength(1)

    expect(await sync(network, later(2 * HOUR))).toMatchObject({ status: 'completed' })
    expect(network).toHaveBeenCalledTimes(1)
  })

  it('stays away for at least an hour after a refusal', async () => {
    const refused = vi.fn<Network>().mockImplementation(async () => new Response('', { status: 403 }))

    expect(await sync(refused)).toMatchObject({ status: 'failed', code: 'source_rate_limited' })
    expect(await h.db.select().from(eventSources)).toMatchObject([{ cooldownUntil: later(HOUR) }])
  })

  it('never shortens a cooldown', async () => {
    await coolDown(h.db, now, 7200)
    await coolDown(h.db, now, 300)
    expect(await h.db.select().from(eventSources)).toMatchObject([{ cooldownUntil: later(7200 * 1000) }])
    expect(await coolingDown(h.db, later(7200 * 1000 - 1))).toBe(true)
    expect(await coolingDown(h.db, later(7200 * 1000))).toBe(false)

    await coolDown(h.db, later(HOUR), 7200)
    expect(await h.db.select().from(eventSources)).toMatchObject([{ cooldownUntil: later(HOUR + 7200 * 1000) }])
  })

  it('asks SB Engaged once when two instances start the same sync', async () => {
    const network = serving([{ id: 1 }, { id: 2 }])

    const results = await Promise.all([sync(network), sync(network)])

    expect(results.map(result => result.status).sort()).toEqual(['busy', 'completed'])
    expect(network).toHaveBeenCalledTimes(1)
    expect(await runs()).toHaveLength(1)
  })

  it('runs once in an hour of the clock, however often it is started', async () => {
    const network = serving([{ id: 1 }, { id: 2 }])
    expect(await sync(network, new Date('2026-11-16T12:17:00.000Z'))).toMatchObject({ status: 'completed' })

    const withoutOne = serving([{ id: 1 }])
    expect(await sync(withoutOne, new Date('2026-11-16T12:17:05.000Z'))).toEqual({ status: 'busy' })
    expect(await sync(withoutOne, new Date('2026-11-16T12:59:59.999Z'))).toEqual({ status: 'busy' })
    expect(withoutOne).not.toHaveBeenCalled()
    expect(await runs()).toHaveLength(1)
    expect(await byExternalId('2')).toMatchObject({ missedSyncCount: 0 })

    expect(await sync(withoutOne, new Date('2026-11-16T13:00:00.000Z'))).toMatchObject({ status: 'completed' })
    expect(await byExternalId('2')).toMatchObject({ missedSyncCount: 1 })
  })
})
