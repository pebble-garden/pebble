import { asc, eq, sql } from 'drizzle-orm'
import type { AvailabilityWindow, SaveSchedule } from '../../../shared/schedule.js'
import type { Deps } from '../context.js'
import type { Queryable, Tx } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { badRequest } from '../http/errors.js'
import { checkRevision } from '../http/revision.js'
import { availabilityWindows, scheduleSettings } from './schema.js'

/** The user's schedule settings: no time zone and nothing shared, at revision 0, until they save. */
export async function getSchedule(db: Queryable, userId: string) {
  const [row] = await db.select({ revision: scheduleSettings.revision, timeZone: scheduleSettings.timeZone, showAvailability: scheduleSettings.showAvailability })
    .from(scheduleSettings).where(eq(scheduleSettings.userId, userId))
  return row ?? { revision: 0, timeZone: null, showAvailability: false }
}

/**
 * Saves the time zone and the sharing choice. The zone must be one Postgres knows, because
 * discovery turns every user's windows into instants with it.
 */
export async function saveSchedule({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SaveSchedule) {
  const { timeZone, showAvailability } = input
  if (timeZone !== null) {
    const { rows } = await db.execute(sql`select 1 from pg_timezone_names where name = ${timeZone}`)
    if (rows.length === 0) throw badRequest('invalid_time_zone', 'Choose a time zone from the list.')
  }
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    checkRevision((await getSchedule(tx, userId)).revision, input.expectedRevision)
    await tx.insert(scheduleSettings).values({ userId, revision: 1, timeZone, showAvailability }).onConflictDoUpdate({
      target: scheduleSettings.userId,
      set: { timeZone, showAvailability, revision: sql`${scheduleSettings.revision} + 1` },
    })
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getSchedule(tx, userId)
  })
}

/** The user's weekly windows, ordered by day and start. */
export async function listAvailabilityWindows(db: Queryable, userId: string): Promise<AvailabilityWindow[]> {
  return db.select({ dayOfWeek: availabilityWindows.dayOfWeek, startTime: availabilityWindows.startTime, endTime: availabilityWindows.endTime })
    .from(availabilityWindows).where(eq(availabilityWindows.userId, userId))
    .orderBy(asc(availabilityWindows.dayOfWeek), asc(availabilityWindows.startTime))
}

/**
 * Replaces the user's weekly windows with the given list, inside the caller's transaction.
 * Refused with 400 `overlapping_windows` when two windows of one day overlap; windows that
 * only touch are kept apart as given.
 */
export async function replaceAvailabilityWindows(tx: Tx, userId: string, windows: readonly AvailabilityWindow[]) {
  const ordered = [...windows].sort((a, b) => a.dayOfWeek - b.dayOfWeek || (a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0))
  if (ordered.some((window, index) => index > 0 && ordered[index - 1]!.dayOfWeek === window.dayOfWeek && window.startTime < ordered[index - 1]!.endTime)) {
    throw badRequest('overlapping_windows', 'Free times on the same day cannot overlap.')
  }
  await lockUsers(tx, userId)
  await tx.delete(availabilityWindows).where(eq(availabilityWindows.userId, userId))
  if (ordered.length > 0) await tx.insert(availabilityWindows).values(ordered.map(window => ({ userId, ...window })))
}

/** Replaces the user's weekly windows and answers the saved list. */
export function saveAvailabilityWindows({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, windows: readonly AvailabilityWindow[]) {
  return db.transaction(async tx => {
    await replaceAvailabilityWindows(tx, userId, windows)
    await realtime.publish(tx, [userId], { event: 'changed' })
    return listAvailabilityWindows(tx, userId)
  })
}
