import { Kysely, PostgresDialect, type Transaction } from 'kysely'
import pg from 'pg'
import type { Database } from './types.js'

// Return int8/numeric as numbers when they fit; timestamps stay Date objects.
pg.types.setTypeParser(pg.types.builtins.INT8, value => {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : value
})

export type Db = Kysely<Database>
export type Tx = Transaction<Database>
/** Either the root handle or an open transaction. */
export type Queryable = Db | Tx

export function createDb(connectionString: string, max = 10): { db: Db, pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max })
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
  return { db, pool }
}
