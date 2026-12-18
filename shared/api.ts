import { z } from 'zod'

// The pieces every route's contract is built from. `backend/README.md` describes the
// conventions they encode.

/** The id of a user, conversation, message, photo, event or report. */
export const UuidSchema = z.uuid()

/**
 * An id the database numbers (a bigint). It travels as a decimal string, because a JSON number
 * cannot hold every bigint, and clients treat it as opaque like any other id.
 */
export const BigintIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/)

/** An instant: ISO 8601 in UTC, as `Date.prototype.toISOString` writes it. */
export const TimestampSchema = z.iso.datetime()

/** A calendar day without a time, such as a birthdate: `YYYY-MM-DD`. */
export const DateSchema = z.iso.date()

/**
 * How many times a resource has changed; 0 before its first write. A read returns it as
 * `revision`, and a write sends the value it last saw as `expectedRevision`.
 */
export const RevisionSchema = z.number().int().nonnegative().safe()

/** What a 409 `revision_conflict` carries in `details`: the revision the server has now. */
export const RevisionConflictDetailsSchema = z.object({ revision: RevisionSchema })

/**
 * A client-chosen id for one attempt to create or change something. Sending the same request
 * again with the same id has no further effect; reusing the id for a different request is 409
 * `request_conflict`.
 */
export const RequestIdSchema = z.uuid()

/** Where the next page of a list starts. Opaque: clients send back what they received. */
export const CursorSchema = z.string().min(1).max(512)

export const MAX_PAGE_SIZE = 100

/** The query parameters of every paginated list. */
export const PageQuerySchema = z.object({
  cursor: CursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
})

/** The body of every paginated list. `nextCursor` is null on the last page. */
export const pageSchema = <Item extends z.ZodType>(item: Item) =>
  z.object({ items: z.array(item), nextCursor: CursorSchema.nullable() })

/** The body of every response that is not a success. */
export const ErrorResponseSchema = z.object({
  error: z.object({
    // Stable snake_case, safe to branch on.
    code: z.string(),
    // Safe to show to the user.
    message: z.string(),
    details: z.unknown().optional(),
  }),
})

export type PageQuery = z.infer<typeof PageQuerySchema>
export type Page<Item> = { items: Item[], nextCursor: string | null }
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>
