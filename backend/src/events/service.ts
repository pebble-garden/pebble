import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { TimestampSchema, UuidSchema } from '../../../shared/api.js'
import type { Point } from '../db/columns.js'
import type { Queryable } from '../db/index.js'
import { notFound } from '../http/errors.js'
import { milesBetween, pointValue } from '../rules/distance.js'
import { events } from './schema.js'

/** What anyone may read of an event. Its coordinates and the bookkeeping of its source stay in the table. */
export const eventColumns = {
  id: events.id,
  title: events.title,
  description: events.description,
  category: events.category,
  startsAt: events.startsAt,
  endsAt: events.endsAt,
  locationName: events.locationName,
  address: events.address,
  city: events.city,
  imageUrl: events.imageUrl,
  source: events.source,
  sourceUrl: events.sourceUrl,
  status: events.status,
}

/** Whether an event's source still lists it as taking place. */
export const takingPlace: SQL<boolean> = sql`${events.status} in ('active', 'rescheduled')`

/** Whether the directory shows an event: it is taking place, and has not started or has not ended. */
const listed: SQL<boolean> = sql`(${takingPlace} and (${events.startsAt} >= now() or ${events.endsAt} >= now()))`

// The directory's order: events still to come by start, then those under way by start, then the
// few that have an end but no start. `phase` tells the three apart.
const phase = sql<number>`case when ${events.startsAt} >= now() then 0 when ${events.startsAt} < now() then 1 else 2 end`

/** Where a page of the directory ends: the sort key of its last event. */
export const EventPositionSchema = z.object({ phase: z.number().int(), startsAt: TimestampSchema.nullable(), id: UuidSchema })
type EventPosition = z.infer<typeof EventPositionSchema>

const after = (position: EventPosition): SQL => sql`(${phase} > ${position.phase} or (${phase} = ${position.phase} and (
  ${events.startsAt} > ${position.startsAt}::timestamptz
  or (${events.startsAt} is not distinct from ${position.startsAt}::timestamptz and ${events.id} > ${position.id}::uuid))))`

/**
 * The directory in its order, from `filter.after` on: at most `limit` events with the position
 * of each. An event carries its distance in miles from `filter.from` when both places are known.
 */
export async function listEvents(db: Queryable, filter: { category?: string, from: Point | null, after: EventPosition | null }, limit: number) {
  const distanceMiles = filter.from
    ? sql<number | null>`round(${milesBetween(events.location, pointValue(filter.from))}::numeric, 1)::float8`
    : sql<null>`null`
  const rows = await db.select({ ...eventColumns, distanceMiles, phase }).from(events)
    .where(and(listed, filter.category === undefined ? undefined : eq(events.category, filter.category), filter.after ? after(filter.after) : undefined))
    .orderBy(phase, asc(events.startsAt), asc(events.id))
    .limit(limit)
  return rows.map(({ phase, ...event }) => ({ event, position: { phase, startsAt: event.startsAt, id: event.id } }))
}

/** Every category that has an event in the directory right now, in alphabetical order. */
export async function listCategories(db: Queryable) {
  const rows = await db.selectDistinct({ category: sql<string>`${events.category}` }).from(events)
    .where(and(listed, sql`btrim(${events.category}) <> ''`))
    .orderBy(asc(events.category))
  return rows.map(row => row.category)
}

/** One event of the directory. 404 once it is over or its source no longer lists it. */
export async function getEvent(db: Queryable, eventId: string) {
  const [event] = await db.select(eventColumns).from(events).where(and(eq(events.id, eventId), listed))
  if (!event) throw notFound('not_found', 'This event is no longer available.')
  return { ...event, distanceMiles: null }
}
