import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { blocks } from '../blocks/schema.js'
import type { Queryable } from '../db/index.js'
import { holds, ref, type UserRef } from './sql.js'

// A block cuts two people off from each other in both directions, whoever placed it: neither
// finds the other in discovery, sees the other's profile or photos, can request, accept or
// message the other, or gets a notification about the other. Every listing that shows people to
// a viewer filters by `notBlocked(viewer, person)`.
//
// Placing a block also ends the pair's connection for good (`revokeContact` in
// `rules/connections.ts`), and unblocking does not bring it back.

/** Whether either user has blocked the other. */
export function blocked(a: UserRef, b: UserRef): SQL<boolean> {
  const k = alias(blocks, 'pair_block')
  return sql`exists (select 1 from ${blocks} as ${k} where (${k.blockerId} = ${ref(a)} and ${k.blockedId} = ${ref(b)}) or (${k.blockerId} = ${ref(b)} and ${k.blockedId} = ${ref(a)}))`
}

export const notBlocked = (a: UserRef, b: UserRef): SQL<boolean> => sql`not ${blocked(a, b)}`

export const isBlocked = (db: Queryable, a: string, b: string) => holds(db, blocked(a, b))
