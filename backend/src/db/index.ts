import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.js'

export type Db = NodePgDatabase<typeof schema>
/** An open transaction: the argument of the `db.transaction()` callback. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Either the root handle or an open transaction. */
export type Queryable = Db | Tx

export function createDb(connectionString: string, max = 10): { db: Db, pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max })
  return { db: drizzle({ client: pool, schema }), pool }
}
