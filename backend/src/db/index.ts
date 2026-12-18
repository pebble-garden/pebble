import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.js'

export type Db = NodePgDatabase<typeof schema>
/** An open transaction: the argument of the `db.transaction()` callback. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** Either the root handle or an open transaction. */
export type Queryable = Db | Tx

export function createDb(connectionString: string, max = 10): { db: Db, pool: pg.Pool } {
  // A connection that cannot be had within 5 seconds fails the request (503) instead of holding it.
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 5000 })
  // An idle connection the server closes (a restart, a switch of the database's leader) is
  // reported here; unheard, that would end the process. The pool drops it and opens a new one
  // when one is next needed.
  pool.on('error', error => console.error(`[db] a pooled connection was lost while idle: ${error.message}`))
  return { db: drizzle({ client: pool, schema }), pool }
}
