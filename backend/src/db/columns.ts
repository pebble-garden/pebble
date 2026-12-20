import { bigint, customType, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from '../auth/schema.js'

// Column builders every module's schema.ts uses, so the same kind of column is declared the same
// way in every table.

/**
 * A moment in time. Stored to the millisecond, which is all a JavaScript `Date` holds, so a value
 * read from the database, sent to a client and sent back compares equal to the stored one.
 */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, precision: 3 })
export const createdAt = () => timestamptz('created_at').notNull().defaultNow()
export const updatedAt = () => timestamptz('updated_at').notNull().defaultNow()

/** The user a row belongs to. The row is deleted with the account. */
export const userRef = (name = 'user_id') => uuid(name).notNull().references(() => users.id, { onDelete: 'cascade' })

/**
 * Optimistic-concurrency counter (see "Revisions" in backend/README.md). 0 means never saved;
 * every successful write adds one.
 */
export const revision = (name = 'revision') => bigint(name, { mode: 'number' }).notNull().default(0)

export interface Point {
  latitude: number
  longitude: number
}

/** Reads the coordinates out of the hex EWKB that PostGIS returns for a point. */
function pointFromEwkb(hex: string): Point {
  const bytes = Buffer.from(hex, 'hex')
  const littleEndian = bytes[0] === 1
  const type = littleEndian ? bytes.readUInt32LE(1) : bytes.readUInt32BE(1)
  // The SRID flag means four more bytes sit between the type and the coordinates.
  const offset = (type & 0x20000000) === 0 ? 5 : 9
  const read = (at: number) => (littleEndian ? bytes.readDoubleLE(at) : bytes.readDoubleBE(at))
  return { longitude: read(offset), latitude: read(offset + 8) }
}

/**
 * A place on Earth: the `geography_point` domain that migration 0001 defines over PostGIS
 * `geography(Point, 4326)`. Written and read as `{ latitude, longitude }`. Distances between two
 * of these come from `rules/distance.ts` only.
 */
export const geographyPoint = customType<{ data: Point, driverData: string }>({
  dataType: () => 'geography_point',
  toDriver: point => `SRID=4326;POINT(${point.longitude} ${point.latitude})`,
  fromDriver: pointFromEwkb,
})
