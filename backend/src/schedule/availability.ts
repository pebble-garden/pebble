import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { SharedAvailability } from '../../../shared/discovery-details.js'
import { ref, type UserRef } from '../rules/sql.js'
import { availabilityWindows, scheduleSettings } from './schema.js'

// A user's weekly windows are wall-clock times in their own zone. Discovery compares people by
// the moments those windows cover over the coming fortnight, so that two people in different
// zones, or either side of a clock change, are compared on real time.

/** A stretch of time someone is free: two instants as ISO 8601 strings with an offset. */
export interface Interval {
  start: string
  end: string
}

/**
 * One row (`starts_at`, `ends_at`) for each occurrence of one of the user's windows on today's
 * date in `zone` or one of the 14 days after it, cut to the 14 days that start now. An
 * occurrence that starts or ends at a wall-clock time the zone skips that day (the hour lost
 * when clocks go forward) is left out rather than moved.
 */
function freeTimes(user: SQL, zone: SQL): SQL {
  const w = alias(availabilityWindows, 'free_window')
  return sql`(select bounds.starts_at, bounds.ends_at
    from generate_series(0, 14) as day_offset
    cross join lateral (select (statement_timestamp() at time zone ${zone})::date + day_offset as local_day) as day
    join ${availabilityWindows} as ${w} on ${w.userId} = ${user} and ${w.dayOfWeek} = extract(dow from day.local_day)::int
    cross join lateral (select day.local_day + (${w.startTime} - time '00:00') as local_start, day.local_day + (${w.endTime} - time '00:00') as local_end) as wall
    cross join lateral (select greatest(wall.local_start at time zone ${zone}, statement_timestamp()) as starts_at,
      least(wall.local_end at time zone ${zone}, statement_timestamp() + interval '14 days') as ends_at) as bounds
    where bounds.ends_at > bounds.starts_at
      and ((wall.local_start at time zone ${zone}) at time zone ${zone}) = wall.local_start
      and ((wall.local_end at time zone ${zone}) at time zone ${zone}) = wall.local_end)`
}

/**
 * The moments a user is free in the next 14 days, as a jsonb array of `{ start, end }` ordered
 * by start: empty when they have no windows, and null when they have saved no time zone, since
 * their windows then name no moment at all. Windows that touch stay separate entries.
 */
export function availabilityIntervals(user: UserRef): SQL<Interval[] | null> {
  const s = alias(scheduleSettings, 'interval_settings')
  return sql`(select case when ${s.timeZone} is null then null else coalesce((
      select jsonb_agg(jsonb_build_object('start', free.starts_at, 'end', free.ends_at) order by free.starts_at)
      from ${freeTimes(sql`${s.userId}`, sql`${s.timeZone}`)} as free), '[]'::jsonb) end
    from ${scheduleSettings} as ${s} where ${s.userId} = ${ref(user)})`
}

/**
 * The first part of a day, in the viewer's zone, in which the viewer and another person are
 * both free for at least 30 minutes during the next 14 days, as jsonb
 * `{ dayOfWeek, period, timeZone }`. Null when there is none, and unless both have saved a time
 * zone and both allow shared free times to be shown. Never a date or an exact time.
 *
 * Each side's free times and the parts of the viewer's days are worked out once, as plain
 * instants, before they are compared: the conversions between wall-clock time and instants are
 * the costly step, and comparing them unconverted repeats it for every combination. In a
 * listing the viewer's side is worked out once for the whole statement.
 */
export function sharedAvailability(viewer: UserRef, person: UserRef): SQL<SharedAvailability | null> {
  const mine = alias(scheduleSettings, 'shared_mine')
  const theirs = alias(scheduleSettings, 'shared_theirs')
  return sql`(
    with zone as materialized (
      select ${mine.timeZone} as time_zone from ${scheduleSettings} as ${mine}
      where ${mine.userId} = ${ref(viewer)} and ${mine.showAvailability} and ${mine.timeZone} is not null
    ), m as materialized (
      select free.starts_at, free.ends_at from zone cross join lateral ${freeTimes(ref(viewer), sql`zone.time_zone`)} as free
    ), t as materialized (
      select free.starts_at, free.ends_at
      from ${scheduleSettings} as ${theirs} cross join lateral ${freeTimes(sql`${theirs.userId}`, sql`${theirs.timeZone}`)} as free
      where ${theirs.userId} = ${ref(person)} and ${theirs.showAvailability} and ${theirs.timeZone} is not null
    ), period as materialized (
      select day.local_day, part.label, zone.time_zone,
        (day.local_day + part.start_hour * interval '1 hour') at time zone zone.time_zone as lo,
        (day.local_day + part.end_hour * interval '1 hour') at time zone zone.time_zone as hi
      from zone
      cross join generate_series(0, 14) as day_offset
      cross join lateral (select (statement_timestamp() at time zone zone.time_zone)::date + day_offset as local_day) as day
      cross join (values ('late night', 0, 6), ('morning', 6, 12), ('afternoon', 12, 18), ('evening', 18, 24)) as part(label, start_hour, end_hour)
    )
    select jsonb_build_object('dayOfWeek', extract(dow from period.local_day)::int, 'period', period.label, 'timeZone', period.time_zone)
    from m
    join t on m.starts_at < t.ends_at and t.starts_at < m.ends_at
    join period on least(m.ends_at, t.ends_at, period.hi) - greatest(m.starts_at, t.starts_at, period.lo) >= interval '30 minutes'
    order by greatest(m.starts_at, t.starts_at, period.lo), period.label
    limit 1)`
}

type Span = [start: number, end: number]

/** The same moments with overlapping and touching intervals joined, ordered by start. */
function merged(intervals: readonly Interval[]): Span[] {
  const ordered = intervals.map((interval): Span => [Date.parse(interval.start), Date.parse(interval.end)]).sort((a, b) => a[0] - b[0])
  const result: Span[] = []
  for (const [start, end] of ordered) {
    const previous = result.at(-1)
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end)
    else result.push([start, end])
  }
  return result
}

/**
 * How much time two people have free together. Every unbroken stretch both are free for at
 * least `minimumMinutes` counts in full; shorter ones do not count. The score is that total
 * over `capMinutes`, at most 1, and null when either has no schedule to compare.
 */
export function continuousAvailabilityScore(a: readonly Interval[] | null, b: readonly Interval[] | null, minimumMinutes: number, capMinutes: number) {
  if (a === null || b === null) return { score: null, usableMinutes: 0 }
  const left = merged(a), right = merged(b)
  let i = 0, j = 0, usableMinutes = 0
  while (i < left.length && j < right.length) {
    const [leftStart, leftEnd] = left[i]!, [rightStart, rightEnd] = right[j]!
    const duration = (Math.min(leftEnd, rightEnd) - Math.max(leftStart, rightStart)) / 60_000
    if (duration >= minimumMinutes) usableMinutes += duration
    if (leftEnd <= rightEnd) i++
    else j++
  }
  return { score: Math.min(1, usableMinutes / capMinutes), usableMinutes }
}
