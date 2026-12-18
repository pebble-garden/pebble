import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'

// Every rule comes in two forms. The SQL form is a condition that a query filters many rows by;
// the check runs that same condition for one user or one pair, so the two can never disagree.

/** A user in a rule's SQL form: an id, or a column or expression that yields one per row. */
export type UserRef = string | SQLWrapper

export const ref = (user: UserRef): SQL => (typeof user === 'string' ? sql`${user}::uuid` : sql`${user}`)

/** Evaluates a condition once and tells whether it holds. */
export async function holds(db: Queryable, condition: SQL) {
  const { rows } = await db.execute<{ holds: boolean | null }>(sql`select ${condition} as holds`)
  return rows[0]?.holds === true
}
