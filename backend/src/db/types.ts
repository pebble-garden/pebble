import type { ColumnType } from 'kysely'
import type { AuthTables } from '../auth/tables.js'

/** Timestamps are read as Date and may be written as Date or ISO strings. */
export type Timestamp = ColumnType<Date, Date | string, Date | string>
/** A column with a database default: optional on insert. */
export type Defaulted<T> = ColumnType<T, T | undefined, T>

export interface RateLimitsTable {
  key: string
  window_start: Timestamp
  count: number
}

interface PlatformTables {
  rate_limits: RateLimitsTable
}

/** Every table. Each module declares its own tables; a new module adds one entry here. */
export interface Database extends AuthTables, PlatformTables {}
