import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Point } from '../db/columns.js'
import type { Queryable } from '../db/index.js'

// Every distance in Pebble is the PostGIS distance between two `geography_point` values, along
// the surface of the WGS 84 spheroid, in miles. Nothing computes a distance any other way.

const METERS_PER_MILE = 1609.344

/** A `{ latitude, longitude }` as a `geography_point` value inside a query. */
export const pointValue = (point: Point): SQL =>
  sql`st_setsrid(st_makepoint(${point.longitude}::float8, ${point.latitude}::float8), 4326)::geography`

/** Miles between two `geography_point` columns or expressions; null when either is null. */
export const milesBetween = (a: SQLWrapper, b: SQLWrapper): SQL<number | null> =>
  sql`(st_distance(${a}, ${b}) / ${sql.raw(String(METERS_PER_MILE))})`

/**
 * Whether two points are at most `miles` apart. Prefer it to comparing `milesBetween` in a
 * filter: this form can use a spatial index.
 */
export const withinMiles = (a: SQLWrapper, b: SQLWrapper, miles: SQLWrapper | number): SQL<boolean> =>
  sql`st_dwithin(${a}, ${b}, ${miles} * ${sql.raw(String(METERS_PER_MILE))})`

export async function distanceMiles(db: Queryable, a: Point, b: Point) {
  const { rows } = await db.execute<{ miles: number }>(sql`select ${milesBetween(pointValue(a), pointValue(b))}::float8 as miles`)
  return rows[0]!.miles
}
