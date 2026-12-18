import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { availabilityIntervals, continuousAvailabilityScore, sharedAvailability, type Interval } from '../../src/schedule/availability.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { createHarness } from '../harness.js'

const h = createHarness()

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const span = (start: string, end: string): Interval => ({ start, end })
const score = (a: Interval[] | null, b: Interval[] | null) => continuousAvailabilityScore(a, b, 60, 240)

/** Midnight UTC of the day `days` after today, and that day's weekday. */
function utcDay(days: number) {
  const midnight = Math.floor(Date.now() / DAY) * DAY + days * DAY
  return { midnight, dayOfWeek: new Date(midnight).getUTCDay() }
}

async function schedule(timeZone: string | null, showAvailability: boolean, windows: [dayOfWeek: number, startTime: string, endTime: string][]) {
  const user = await h.user()
  await h.db.insert(scheduleSettings).values({ userId: user.id, revision: 1, timeZone, showAvailability })
  if (windows.length > 0) await h.db.insert(availabilityWindows).values(windows.map(([dayOfWeek, startTime, endTime]) => ({ userId: user.id, dayOfWeek, startTime, endTime })))
  return user
}

const everyDay = (startTime: string, endTime: string) => Array.from({ length: 7 }, (_, dayOfWeek): [number, string, string] => [dayOfWeek, startTime, endTime])

async function intervalsOf(userId: string) {
  const { rows } = await h.db.execute<{ intervals: Interval[] | null }>(sql`select ${availabilityIntervals(userId)} as intervals`)
  return rows[0]!.intervals?.map(interval => ({ start: Date.parse(interval.start), end: Date.parse(interval.end) })) ?? null
}

async function shared(viewerId: string, personId: string) {
  const { rows } = await h.db.execute(sql`select ${sharedAvailability(viewerId, personId)} as shared`)
  return rows[0]!.shared
}

describe('how much time two people have free together', () => {
  it('counts an unbroken stretch that windows split at midnight make together', () => {
    const overnight = [span('2026-10-28T23:00:00Z', '2026-10-29T00:00:00Z'), span('2026-10-29T00:00:00Z', '2026-10-29T02:00:00Z')]
    expect(score(overnight, [span('2026-10-28T23:30:00Z', '2026-10-29T01:30:00Z')])).toEqual({ score: 0.5, usableMinutes: 120 })
  })

  it('counts time listed twice once', () => {
    const window = [span('2026-10-28T17:00:00Z', '2026-10-28T19:00:00Z')]
    expect(score([...window, ...window], window).usableMinutes).toBe(120)
  })

  it('ignores a stretch shorter than the minimum and counts one of exactly the minimum', () => {
    const window = [span('2026-10-28T17:00:00Z', '2026-10-28T19:00:00Z')]
    expect(score([span('2026-10-28T17:00:00Z', '2026-10-28T17:30:00Z')], window)).toEqual({ score: 0, usableMinutes: 0 })
    expect(score([span('2026-10-28T17:00:00Z', '2026-10-28T17:59:59Z')], window).usableMinutes).toBe(0)
    expect(score([span('2026-10-28T17:00:00Z', '2026-10-28T18:00:00Z')], window)).toEqual({ score: 0.25, usableMinutes: 60 })
  })

  it('adds up separate stretches and stops at the cap', () => {
    const mornings = [span('2026-10-28T09:00:00Z', '2026-10-28T10:30:00Z'), span('2026-10-29T09:00:00Z', '2026-10-29T10:30:00Z')]
    expect(score(mornings, [span('2026-10-28T00:00:00Z', '2026-10-30T00:00:00Z')])).toEqual({ score: 0.75, usableMinutes: 180 })
    const always = [span('2026-10-28T00:00:00Z', '2026-10-30T00:00:00Z')]
    expect(score(always, always)).toEqual({ score: 1, usableMinutes: 2880 })
  })

  it('is unknown when either has no schedule, and nothing when one has no free time', () => {
    const window = [span('2026-10-28T17:00:00Z', '2026-10-28T19:00:00Z')]
    expect(score(null, window)).toEqual({ score: null, usableMinutes: 0 })
    expect(score(window, null)).toEqual({ score: null, usableMinutes: 0 })
    expect(score([], window)).toEqual({ score: 0, usableMinutes: 0 })
  })

  it('compares instants, whatever offsets they are written with', () => {
    // The hour that happens twice when clocks go back, and the day they go forward.
    expect(score([span('2026-11-01T01:00:00-04:00', '2026-11-01T02:00:00-05:00')], [span('2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z')])).toEqual({ score: 0.25, usableMinutes: 60 })
    expect(score([span('2026-03-08T01:30:00-05:00', '2026-03-08T03:30:00-04:00')], [span('2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z')]).usableMinutes).toBe(60)
  })
})

describe('the moments a user is free', () => {
  it('are unknown without a time zone', async () => {
    const [unsaved, zoneless] = [await h.user(), await schedule(null, true, everyDay('09:00:00', '10:00:00'))]
    expect(await intervalsOf(unsaved.id)).toBeNull()
    expect(await intervalsOf(zoneless.id)).toBeNull()
  })

  it('are none for a user with a time zone and no windows', async () => {
    const user = await schedule('UTC', false, [])
    expect(await intervalsOf(user.id)).toEqual([])
  })

  it('cover the 14 days that start now, one entry per window and day, in order', async () => {
    const user = await schedule('UTC', false, everyDay('00:00:00', '24:00:00'))
    const before = Date.now()
    const intervals = (await intervalsOf(user.id))!
    expect(intervals).toHaveLength(15)
    expect(intervals[0]!.start).toBeGreaterThanOrEqual(before - 5000)
    expect(intervals[0]!.start).toBeLessThanOrEqual(Date.now() + 5000)
    expect(intervals.at(-1)!.end - intervals[0]!.start).toBe(14 * DAY)
    for (const [index, interval] of intervals.entries()) {
      expect(interval.end).toBeGreaterThan(interval.start)
      if (index > 0) expect(interval.start).toBe(intervals[index - 1]!.end)
      if (index > 0 && index < 14) expect(interval.end - interval.start).toBe(DAY)
    }
  })

  it('place a window on its weekday, and end one that runs to 24:00 at the next midnight', async () => {
    const day = utcDay(3)
    const user = await schedule('UTC', false, [[day.dayOfWeek, '09:00:00', '10:30:00'], [day.dayOfWeek, '23:00:00', '24:00:00']])
    const intervals = (await intervalsOf(user.id))!
    expect(intervals).toEqual([
      { start: day.midnight + 9 * HOUR, end: day.midnight + 10.5 * HOUR },
      { start: day.midnight + 23 * HOUR, end: day.midnight + DAY },
      { start: day.midnight + 7 * DAY + 9 * HOUR, end: day.midnight + 7 * DAY + 10.5 * HOUR },
      { start: day.midnight + 7 * DAY + 23 * HOUR, end: day.midnight + 8 * DAY },
    ])
  })

  it('read the windows in the user\'s own zone', async () => {
    const day = utcDay(3)
    // 09:00 in Tokyo is midnight UTC of the same date all year.
    const user = await schedule('Asia/Tokyo', false, [[day.dayOfWeek, '09:00:00', '10:00:00']])
    const intervals = (await intervalsOf(user.id))!
    expect(intervals).toContainEqual({ start: day.midnight, end: day.midnight + HOUR })
    expect(intervals.every(interval => (interval.start - day.midnight) % (7 * DAY) === 0)).toBe(true)
  })

  it('are only the user\'s own', async () => {
    const [mine] = [await schedule('UTC', false, []), await schedule('UTC', false, everyDay('09:00:00', '10:00:00'))]
    expect(await intervalsOf(mine.id)).toEqual([])
  })

  it('rest on how Postgres reads wall-clock times around a clock change', async () => {
    const { rows } = await h.db.execute(sql`select
      (timestamp '2026-11-01 01:30' at time zone 'America/New_York') = timestamptz '2026-11-01 06:30+00' as repeated_hour_is_the_later_one,
      ((timestamp '2026-03-08 02:30' at time zone 'America/New_York') at time zone 'America/New_York') <> timestamp '2026-03-08 02:30' as skipped_hour_does_not_round_trip`)
    expect(rows[0]).toEqual({ repeated_hour_is_the_later_one: true, skipped_hour_does_not_round_trip: true })
  })
})

describe('a free time two people share', () => {
  it('is the weekday and part of the day of their first 30 minutes together', async () => {
    const day = utcDay(3)
    const viewer = await schedule('UTC', true, [[day.dayOfWeek, '13:00:00', '15:00:00']])
    const person = await schedule('UTC', true, [[day.dayOfWeek, '14:00:00', '16:00:00']])
    expect(await shared(viewer.id, person.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'afternoon', timeZone: 'UTC' })
    expect(await shared(person.id, viewer.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'afternoon', timeZone: 'UTC' })
  })

  it('needs 30 minutes inside one part of the day', async () => {
    const day = utcDay(3)
    const viewer = await schedule('UTC', true, [[day.dayOfWeek, '13:00:00', '14:20:00'], [day.dayOfWeek, '17:45:00', '18:15:00']])
    const short = await schedule('UTC', true, [[day.dayOfWeek, '14:00:00', '15:00:00'], [day.dayOfWeek, '17:45:00', '18:15:00']])
    expect(await shared(viewer.id, short.id)).toBeNull()
    const enough = await schedule('UTC', true, [[day.dayOfWeek, '13:50:00', '15:00:00']])
    expect(await shared(viewer.id, enough.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'afternoon', timeZone: 'UTC' })
  })

  it('names the earlier part of the day when the time together spans two', async () => {
    const day = utcDay(3)
    const viewer = await schedule('UTC', true, [[day.dayOfWeek, '11:30:00', '12:30:00']])
    const person = await schedule('UTC', true, [[day.dayOfWeek, '11:00:00', '13:00:00']])
    expect(await shared(viewer.id, person.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'morning', timeZone: 'UTC' })
  })

  it('is told in the viewer\'s zone and on the viewer\'s calendar', async () => {
    const day = utcDay(3)
    // 14:00 to 15:00 UTC is 23:00 to 24:00 in Tokyo on the same date.
    const person = await schedule('UTC', true, [[day.dayOfWeek, '14:00:00', '15:00:00']])
    const viewer = await schedule('Asia/Tokyo', true, [[day.dayOfWeek, '22:00:00', '24:00:00']])
    expect(await shared(viewer.id, person.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'evening', timeZone: 'Asia/Tokyo' })
    expect(await shared(person.id, viewer.id)).toEqual({ dayOfWeek: day.dayOfWeek, period: 'afternoon', timeZone: 'UTC' })
  })

  it('is shown only when both allow it', async () => {
    const day = utcDay(3)
    const window: [number, string, string][] = [[day.dayOfWeek, '13:00:00', '15:00:00']]
    const [open, closed] = [await schedule('UTC', true, window), await schedule('UTC', false, window)]
    expect(await shared(open.id, closed.id)).toBeNull()
    expect(await shared(closed.id, open.id)).toBeNull()
  })

  it('is unknown when either has no time zone or no schedule saved', async () => {
    const day = utcDay(3)
    const window: [number, string, string][] = [[day.dayOfWeek, '13:00:00', '15:00:00']]
    const [open, zoneless, unsaved] = [await schedule('UTC', true, window), await schedule(null, true, window), await h.user()]
    expect(await shared(open.id, zoneless.id)).toBeNull()
    expect(await shared(zoneless.id, open.id)).toBeNull()
    expect(await shared(open.id, unsaved.id)).toBeNull()
    expect(await shared(unsaved.id, open.id)).toBeNull()
  })

  it('is none for two people who are never free together', async () => {
    const day = utcDay(3)
    const viewer = await schedule('UTC', true, [[day.dayOfWeek, '09:00:00', '10:00:00']])
    const person = await schedule('UTC', true, [[(day.dayOfWeek + 1) % 7, '09:00:00', '10:00:00']])
    expect(await shared(viewer.id, person.id)).toBeNull()
  })
})
