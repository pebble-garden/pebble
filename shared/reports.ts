import { z } from 'zod'
import { RequestIdSchema, TimestampSchema, UuidSchema } from './api.js'
import { storedText } from './text.js'

/** Why someone is reported. The values are stored and shown as they are. */
export const ReportReasonSchema = z.enum(['Harassment', 'Inappropriate content', 'Impersonation', 'Safety concern', 'Other'])

/** How long the reporter's own words may be, in characters. */
export const REPORT_CONTEXT_MAX = 1000

/** What the reporter adds in their own words. It may be empty and is kept exactly as written. */
const ReportContextSchema = storedText(REPORT_CONTEXT_MAX)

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

export type SubmitReport = z.infer<typeof SubmitReportSchema>
