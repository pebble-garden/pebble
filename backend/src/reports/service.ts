import { and, desc, eq, gt, sql } from 'drizzle-orm'
import type { SubmitReport } from '../../../shared/reports.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { ApiError, badRequest, notFound } from '../http/errors.js'
import { requestConflict } from '../http/idempotency.js'
import { reports } from './schema.js'

// How many reports one person may send within a number of hours, whoever the reports are about.
const REPORT_LIMITS = [{ reports: 5, hours: 1 }, { reports: 20, hours: 24 }] as const

const HOUR_MS = 60 * 60 * 1000

// What the reporter gets back. The reason and their own words go to the team only.
const receipt = { id: reports.id, requestId: reports.requestId, targetId: reports.targetId, receivedAt: reports.receivedAt }

const sentBy = (reporterId: string, requestId: string) => and(eq(reports.reporterId, reporterId), eq(reports.requestId, requestId))

/**
 * The limit that keeps a reporter from sending another report right now, with the moment the
 * next one fits; null while they are under both. When both are full it is the one that frees a
 * place later.
 */
async function limitReached(db: Queryable, reporterId: string) {
  let reached: { limit: typeof REPORT_LIMITS[number], availableAt: Date } | null = null
  for (const limit of REPORT_LIMITS) {
    // The report that has to leave the period before another one fits.
    const [deciding] = await db.select({ receivedAt: reports.receivedAt }).from(reports)
      .where(and(eq(reports.reporterId, reporterId), gt(reports.receivedAt, sql`now() - make_interval(hours => ${limit.hours})`)))
      .orderBy(desc(reports.receivedAt)).offset(limit.reports - 1).limit(1)
    if (!deciding) continue
    const availableAt = new Date(deciding.receivedAt.getTime() + limit.hours * HOUR_MS)
    if (!reached || availableAt > reached.availableAt) reached = { limit, availableAt }
  }
  return reached
}

/**
 * Files a report about `targetId` and answers with its receipt. Nobody is told, least of all the
 * person reported, and whether that account exists is not looked at, so the answer says nothing
 * about it. The same report sent again under the same `requestId` gets the first receipt, also
 * once a limit is reached; the same id with a different report is 409 `request_conflict`.
 *
 * Refused with 400 `invalid_target` about oneself, and with 429 `report_limit` once the reporter
 * has sent 5 reports within an hour or 20 within 24 hours; `details.availableAt` is the moment
 * the next one fits.
 */
export function submitReport({ db }: Pick<Deps, 'db'>, reporterId: string, report: SubmitReport) {
  const { requestId, targetId, reason, context } = report
  if (targetId === reporterId) throw badRequest('invalid_target', 'Choose someone other than yourself.')
  return db.transaction(async tx => {
    // One report of a reporter at a time: looking for the request id and counting against the
    // limits then both see every report they sent before this one.
    await lockUsers(tx, reporterId)
    const [sent] = await tx.select().from(reports).where(sentBy(reporterId, requestId))
    if (sent) {
      if (sent.targetId !== targetId || sent.reason !== reason || sent.context !== context) throw requestConflict()
      return { id: sent.id, requestId, targetId, receivedAt: sent.receivedAt }
    }
    const reached = await limitReached(tx, reporterId)
    if (reached) {
      const { limit, availableAt } = reached
      const period = limit.hours === 1 ? 'hour' : `${limit.hours} hours`
      const retryAfterSeconds = Math.max(1, Math.ceil((availableAt.getTime() - Date.now()) / 1000))
      throw new ApiError(429, 'report_limit', `You have sent ${limit.reports} reports in the last ${period}. Try again later.`, { availableAt }, { 'Retry-After': String(retryAfterSeconds) })
    }
    const [created] = await tx.insert(reports).values({ reporterId, requestId, targetId, reason, context }).returning(receipt)
    return created!
  })
}

/** The receipt of the report `reporterId` sent under `requestId`. 404 when they sent none under it. */
export async function getReportReceipt(db: Queryable, reporterId: string, requestId: string) {
  const [found] = await db.select(receipt).from(reports).where(sentBy(reporterId, requestId))
  if (!found) throw notFound('not_found', 'No report was received under this id.')
  return found
}
