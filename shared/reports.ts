import { z } from 'zod'
import { RequestIdSchema, TimestampSchema, UuidSchema } from './api.js'

/** Why someone is reported. The values are stored and shown as they are. */
export const ReportReasonSchema = z.enum(['Harassment', 'Inappropriate content', 'Impersonation', 'Safety concern', 'Other'])

/** How long the reporter's own words may be, in characters. */
export const REPORT_CONTEXT_MAX = 1000

/**
 * What the reporter adds in their own words. It may be empty and is kept exactly as written, so
 * it must be text the database can hold unchanged: no NUL and no half of a surrogate pair. Its
 * length is counted in characters, as the database counts it, so an emoji counts once.
 */
const ReportContextSchema = z.string()
  // With the `u` flag a whole surrogate pair is one character, so only an unpaired half matches.
  .refine(value => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value), 'Use text without unreadable characters.')
  .refine(value => Array.from(value).length <= REPORT_CONTEXT_MAX, `Use at most ${REPORT_CONTEXT_MAX} characters.`)

/** The body of `POST /api/reports`. */
export const SubmitReportSchema = z.object({
  requestId: RequestIdSchema,
  // The person the report is about.
  targetId: UuidSchema,
  reason: ReportReasonSchema,
  context: ReportContextSchema,
}).strict()

/**
 * Proof that a report was received: the answer of `POST /api/reports` and of
 * `GET /api/reports/:requestId`. It repeats neither the reason nor the reporter's words, and
 * says nothing about what the team does with the report.
 */
export const ReportReceiptSchema = z.object({
  id: UuidSchema,
  requestId: RequestIdSchema,
  targetId: UuidSchema,
  receivedAt: TimestampSchema,
})

/** What a 429 `report_limit` carries in `details`: when the reporter may send another report. */
export const ReportLimitDetailsSchema = z.object({ availableAt: TimestampSchema })

export type ReportReason = z.infer<typeof ReportReasonSchema>
export type SubmitReport = z.infer<typeof SubmitReportSchema>
export type ReportReceipt = z.infer<typeof ReportReceiptSchema>
