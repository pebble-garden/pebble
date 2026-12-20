import { and, eq, gt, gte, lt, not, notInArray, sql } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import type { Db, Tx } from '../db/index.js'
import { take, type Limit } from '../http/rate-limit.js'
import { eventPhotoLookups, events, ingestionRuns } from './schema.js'
import { normalizeEvent, parseCalendar, selectWindow, type CalendarEvent, type SourceEvent } from './sbengaged-calendar.js'
import { coolDown, coolingDown, SBENGAGED } from './sbengaged-cooldown.js'
import { nextLookupAt } from './sbengaged-photos.js'
import { fetchCalendar, SourceError, type Network, type SourceErrorCode } from './sbengaged-source.js'

// The sync reads SB Engaged's calendar once and makes the `events` table say what the calendar
// says about the next thirty days.

const DAY = 24 * 60 * 60 * 1000
/** How far ahead of now a sync reads. */
const WINDOW_DAYS = 30
/** How long an event stays in the table after it is over. */
const KEPT_DAYS = 2
/** Syncs in a row that an event may be missing from the calendar before it is taken off the directory. */
const MISSES_ALLOWED = 2
const ROWS_PER_STATEMENT = 100

// One sync per hour of the clock, whatever starts it and however often: a run that is started
// again, as a job that failed is, neither asks SB Engaged twice nor counts a missing event twice.
const hourly: Limit = { name: 'events.sync', max: 1, windowSeconds: 3600 }

const instant = (date: Date) => sql`${date.toISOString()}::timestamptz`
const excluded = (column: PgColumn) => sql`excluded.${sql.identifier(column.name)}`

interface Window {
  startsAt: Date
  endsAt: Date
}

/**
 * The rows to store for the calendar's events of the window. Throws a `SourceError` when they
 * cannot be trusted as a whole: one of them cannot be stored, there is none, or two share an id.
 */
function accept(listed: CalendarEvent[]) {
  const rows = listed.map(event => {
    const normalized = normalizeEvent(event)
    if (!normalized.success) throw new SourceError('calendar_event_invalid', null, normalized.reason)
    return normalized.event
  })
  if (!rows.length) throw new SourceError('empty_calendar_window')
  if (new Set(rows.map(row => row.externalId)).size !== rows.length) throw new SourceError('duplicate_calendar_events')
  return rows
}

/**
 * Writes what the calendar says. An event keeps its id, its poster and the time its poster was
 * last looked up; every event gets a poster lookup, due at once when it has never had one.
 */
async function upsert(tx: Tx, rows: SourceEvent[], now: Date) {
  const saved = await tx.insert(events)
    .values(rows.map(row => ({ ...row, source: SBENGAGED, status: 'active', lastSyncedAt: now })))
    .onConflictDoUpdate({
      target: [events.source, events.externalId],
      set: {
        title: excluded(events.title),
        description: excluded(events.description),
        category: excluded(events.category),
        startsAt: excluded(events.startsAt),
        endsAt: excluded(events.endsAt),
        locationName: excluded(events.locationName),
        sourceUrl: excluded(events.sourceUrl),
        lastSyncedAt: excluded(events.lastSyncedAt),
        status: excluded(events.status),
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: events.id, startsAt: events.startsAt, imageUrl: events.imageUrl, detailsSyncedAt: events.detailsSyncedAt })
  await tx.insert(eventPhotoLookups)
    .values(saved.map(event => ({
      eventId: event.id,
      checkedAt: event.detailsSyncedAt,
      outcome: !event.detailsSyncedAt ? 'pending' : event.imageUrl ? 'photo' : 'no_photo',
      nextAttemptAt: event.detailsSyncedAt
        ? nextLookupAt(event.detailsSyncedAt, { hasPhoto: event.imageUrl !== null, startsAt: event.startsAt }, now)
        : now,
    })))
    .onConflictDoUpdate({
      target: eventPhotoLookups.eventId,
      // A lookup that got its answer may come due sooner, as its event draws near. One that is
      // waiting after a failure keeps its time.
      set: {
        nextAttemptAt: sql`case when ${eventPhotoLookups.outcome} in ('photo', 'no_photo')
          then least(${eventPhotoLookups.nextAttemptAt}, ${excluded(eventPhotoLookups.nextAttemptAt)})
          else ${eventPhotoLookups.nextAttemptAt} end`,
      },
    })
  return saved.length
}

/**
 * Settles the events the calendar no longer lists. One that starts inside the window and is
 * missing for the second sync in a row becomes inactive; one that is listed starts over at no
 * misses. An event its source cancelled, postponed or rescheduled is left as it is.
 */
async function reconcile(tx: Tx, rows: SourceEvent[], window: Window) {
  const seen = sql`${events.externalId} = any(${sql.param(rows.map(row => row.externalId))}::text[])`
  const reset = await tx.update(events)
    .set({ missedSyncCount: 0, updatedAt: sql`now()` })
    .where(and(eq(events.source, SBENGAGED), seen, gt(events.missedSyncCount, 0)))
    .returning({ id: events.id })
  const missed = await tx.update(events)
    .set({
      missedSyncCount: sql`${events.missedSyncCount} + 1`,
      status: sql`case when ${events.missedSyncCount} + 1 >= ${MISSES_ALLOWED} then 'inactive' else ${events.status} end`,
      updatedAt: sql`now()`,
    })
    .where(and(
      eq(events.source, SBENGAGED),
      not(seen),
      gte(events.startsAt, window.startsAt),
      lt(events.startsAt, window.endsAt),
      lt(events.missedSyncCount, MISSES_ALLOWED),
      notInArray(events.status, ['cancelled', 'postponed', 'rescheduled']),
    ))
    .returning({ misses: events.missedSyncCount })
  return {
    resetCount: reset.length,
    missedCount: missed.length,
    inactivatedCount: missed.filter(event => event.misses >= MISSES_ALLOWED).length,
  }
}

/** Deletes the events that have been over for more than two days. */
async function prune(tx: Tx, now: Date) {
  const cutoff = new Date(now.getTime() - KEPT_DAYS * DAY)
  const deleted = await tx.delete(events)
    .where(and(eq(events.source, SBENGAGED), sql`coalesce(${events.endsAt}, ${events.startsAt}) < ${instant(cutoff)}`))
    .returning({ id: events.id })
  return deleted.length
}

export type SyncResult =
  /** SB Engaged was not asked: it is cooling down, or this hour's sync has run. */
  | { status: 'cooldown' | 'busy' }
  | { status: 'completed', runId: string }
  | { status: 'failed', runId: string, code: SourceErrorCode }

/**
 * One sync: a single request for the calendar, then, in one transaction, the upserts, the
 * settling of events no longer listed and the deletion of old ones. A calendar that is not whole,
 * holds an event that cannot be stored or lists nothing in the window changes nothing. Every sync
 * that asks SB Engaged leaves a row in `ingestion_runs`.
 */
export async function syncEvents(db: Db, options: { network?: Network, now?: Date } = {}): Promise<SyncResult> {
  const { network = fetch, now = new Date() } = options
  if (await coolingDown(db, now)) return { status: 'cooldown' }
  if (await take(db, hourly, String(Math.floor(now.getTime() / (hourly.windowSeconds * 1000)))) !== null) return { status: 'busy' }

  const window = { startsAt: now, endsAt: new Date(now.getTime() + WINDOW_DAYS * DAY) }
  const [run] = await db.insert(ingestionRuns)
    .values({ source: SBENGAGED, mode: 'full', windowStartsAt: window.startsAt, windowEndsAt: window.endsAt })
    .returning({ id: ingestionRuns.id })
  const runId = run!.id
  const counts = { requestCount: 0, fetchedCount: 0, acceptedCount: 0 }
  const finish = (values: Partial<typeof ingestionRuns.$inferInsert>) =>
    db.update(ingestionRuns).set({ ...counts, ...values, finishedAt: sql`now()` }).where(eq(ingestionRuns.id, runId))
  const counted: Network = (...request) => {
    counts.requestCount += 1
    return network(...request)
  }

  try {
    const listed = selectWindow(parseCalendar(await fetchCalendar(counted, now)), window.startsAt, window.endsAt)
    counts.fetchedCount = listed.length
    const rows = accept(listed)
    counts.acceptedCount = rows.length
    const stored = await db.transaction(async tx => {
      let upsertedCount = 0
      for (let offset = 0; offset < rows.length; offset += ROWS_PER_STATEMENT) {
        upsertedCount += await upsert(tx, rows.slice(offset, offset + ROWS_PER_STATEMENT), now)
      }
      return { upsertedCount, ...await reconcile(tx, rows, window), deletedCount: await prune(tx, now) }
    })
    await finish({ status: 'completed', ...stored })
    return { status: 'completed', runId }
  } catch (error) {
    if (!(error instanceof SourceError)) {
      await finish({ status: 'failed', errorSummary: [{ code: 'event_sync_failed' }] })
      throw error
    }
    if (error.cooldownSeconds !== null) await coolDown(db, now, error.cooldownSeconds)
    await finish({ status: 'failed', errorSummary: [{ code: error.code, ...(error.reason ? { reason: error.reason } : {}) }] })
    return { status: 'failed', runId, code: error.code }
  }
}
