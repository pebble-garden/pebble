import { z } from 'zod'
import { RevisionSchema } from './api.js'

// A user's schedule: the time zone their free times are in, whether a shared free time may be
// shown on their card, and the weekly windows themselves. The settings and the windows are saved
// separately, because one screen changes the first and another replaces the second.

/**
 * A named IANA zone such as `America/New_York`, or `UTC`. Fixed offsets and abbreviations are
 * not zones: they would not follow daylight saving time.
 */
export const TimeZoneSchema = z.string().min(1).max(100).refine(value => {
  if (value !== 'UTC' && !value.includes('/')) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format()
    return true
  } catch {
    return false
  }
}, 'Choose a time zone from the list.')

/** `GET /api/schedule` and the answer to a save. `timeZone` is null until one has been saved. */
export const ScheduleSchema = z.object({
  revision: RevisionSchema,
  timeZone: z.string().min(1).max(100).nullable(),
  showAvailability: z.boolean(),
})

/** `PUT /api/schedule`. */
export const SaveScheduleSchema = z.object({
  expectedRevision: RevisionSchema,
  timeZone: TimeZoneSchema.nullable(),
  showAvailability: z.boolean(),
}).strict()

/** A time of day, `HH:MM:SS`. `24:00:00` is the end of the day and only ever ends a window. */
const TimeOfDaySchema = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d|24:00:00)$/)

/** One weekly window in the user's own time zone. `dayOfWeek` 0 is Sunday. */
export const AvailabilityWindowSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: TimeOfDaySchema,
  endTime: TimeOfDaySchema,
}).strict().refine(window => window.startTime < window.endTime, 'A window must end after it starts.')

/**
 * `GET /api/schedule/windows`, and the body and answer of `PUT /api/schedule/windows`, which
 * replaces the whole list. Windows come back ordered by day and start.
 */
export const AvailabilityWindowsSchema = z.object({
  windows: z.array(AvailabilityWindowSchema).max(56),
}).strict()

export type Schedule = z.infer<typeof ScheduleSchema>
export type SaveSchedule = z.infer<typeof SaveScheduleSchema>
export type AvailabilityWindow = z.infer<typeof AvailabilityWindowSchema>
export type AvailabilityWindows = z.infer<typeof AvailabilityWindowsSchema>
