import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { TimestampSchema, UuidSchema } from '../../../shared/api.js'
import type { Point } from '../db/columns.js'
import type { EventsQuery } from '../../../shared/events.js'
import type { Db, Queryable } from '../db/index.js'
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

type DirectoryFilter = Pick<EventsQuery, 'q' | 'category' | 'startDate' | 'endDate' | 'includeTotal'> & {
  from: Point | null
  after: EventPosition | null
}

function matching({ category, q, startDate, endDate }: DirectoryFilter) {
  // Use local midnight on both boundaries, including 23- and 25-hour campus days.
  const text = sql`lower(concat_ws(' ', ${events.title}, ${events.locationName}, ${events.address},
    ${events.city}, ${events.category}, ${events.description},
    to_char(${events.startsAt} at time zone 'America/New_York', 'FMDay FMMonth DD YYYY')))`
  return and(
    listed,
    category === undefined ? undefined : inArray(events.category, Array.isArray(category) ? category : [category]),
    startDate === undefined ? undefined : sql`${events.startsAt} >= (${startDate}::date::timestamp at time zone 'America/New_York')`,
    endDate === undefined ? undefined : sql`${events.startsAt} < ((${endDate}::date + 1)::timestamp at time zone 'America/New_York')`,
    ...Array.from(new Set(q?.split(/\s+/)), word => sql`strpos(${text}, lower(${word})) > 0`),
  )
}

/** Keep the optional count and page on the same snapshot, including an empty final page. */
export async function listEvents(db: Db, filter: DirectoryFilter, limit: number) {
  const matches = matching(filter)
  const distanceMiles = filter.from
    ? sql<number | null>`round(${milesBetween(events.location, pointValue(filter.from))}::numeric, 1)::float8`
    : sql<null>`null`
  async function page(connection: Queryable) {
    const rows = await connection.select({ ...eventColumns, distanceMiles, phase }).from(events)
      .where(and(matches, filter.after ? after(filter.after) : undefined))
      .orderBy(phase, asc(events.startsAt), asc(events.id))
      .limit(limit)
    return rows.map(({ phase, ...event }) => ({ event, position: { phase, startsAt: event.startsAt, id: event.id } }))
  }
  if (filter.includeTotal !== 'true') return { rows: await page(db), total: undefined }
  return db.transaction(async tx => ({
    total: await tx.$count(events, matches),
    rows: await page(tx),
  }), { isolationLevel: 'repeatable read', accessMode: 'read only' })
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
