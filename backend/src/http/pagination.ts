import type { z } from 'zod'
import { badRequest } from './errors.js'

export const DEFAULT_PAGE_SIZE = 30

/** A cursor is opaque to clients: the sort key of the last item of a page, as base64url JSON. */
export function encodeCursor(position: unknown) {
  return Buffer.from(JSON.stringify(position)).toString('base64url')
}

/** Reads a cursor a client sent back. Anything this API did not issue is 400 `invalid_cursor`. */
export function decodeCursor<S extends z.ZodType>(cursor: string, schema: S): z.infer<S> {
  let position: unknown
  try {
    position = JSON.parse(Buffer.from(cursor, 'base64url').toString())
  } catch {
    position = undefined
  }
  const parsed = schema.safeParse(position)
  if (!parsed.success) throw badRequest('invalid_cursor', 'This page link is not valid. Start again from the first page.')
  return parsed.data
}

/**
 * Turns the rows of a query that asked for `limit + 1` rows into a page. `nextCursor` is null
 * on the last page, otherwise the position of the last item returned.
 */
export function pageOf<Row>(rows: Row[], limit: number, position: (row: Row) => unknown) {
  const items = rows.slice(0, limit)
  const last = items[items.length - 1]
  return { items, nextCursor: rows.length > limit && last !== undefined ? encodeCursor(position(last)) : null }
}
