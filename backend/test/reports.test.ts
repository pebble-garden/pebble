import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ReportLimitDetailsSchema, ReportReceiptSchema, ReportReasonSchema, type SubmitReport } from '../../shared/reports.js'
import { deleteUser } from '../src/auth/store.js'
import { pushOutbox } from '../src/push/schema.js'
import { reports } from '../src/reports/schema.js'
import { createFixtures, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

const NOBODY = '7d0d3c53-7f6e-4f2a-9d43-3f1f8f6f0001'
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const reportAbout = (targetId: string, changes: Partial<SubmitReport> = {}): SubmitReport =>
  ({ requestId: crypto.randomUUID(), targetId, reason: 'Harassment', context: 'They would not stop messaging me.', ...changes })
const submit = (reporter: TestUser, body: unknown) => h.request('POST', '/api/reports', { token: reporter.token, body })
const receiptOf = (reporter: TestUser, requestId: string) => h.request('GET', `/api/reports/${requestId}`, { token: reporter.token })
const answer = ({ status, body }: { status: number, body: unknown }) => ({ status, body })
const stored = () => h.db.select().from(reports).orderBy(asc(reports.receivedAt), asc(reports.id))

/** Reports a reporter sent some time ago, written the way the route leaves them. */
async function sentAgo(reporter: TestUser, ...agesMs: number[]) {
  const now = Date.now()
  const rows = agesMs.map(age => ({ reporterId: reporter.id, requestId: crypto.randomUUID(), targetId: NOBODY, reason: 'Other', context: '', receivedAt: new Date(now - age) }))
  await h.db.insert(reports).values(rows)
  return rows
}
const times = (count: number, age: (index: number) => number) => Array.from({ length: count }, (_, index) => age(index))

const publish = vi.spyOn(h.deps.realtime, 'publish')
beforeEach(() => publish.mockClear())

describe('POST /api/reports', () => {
  it('stores the report as written and answers with a receipt that repeats none of it', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    const report = reportAbout(target.id, { reason: 'Safety concern', context: '  First line.\n\nSecond line, with an emoji 🌱 and trailing spaces.  ' })

    const sent = await submit(reporter, report)
    expect(sent.status).toBe(201)
    const [row] = await stored()
    expect(row).toEqual({ id: expect.any(String), reporterId: reporter.id, requestId: report.requestId, targetId: target.id, reason: report.reason, context: report.context, receivedAt: expect.any(Date) })
    expect(sent.body).toEqual({ id: row!.id, requestId: report.requestId, targetId: target.id, receivedAt: row!.receivedAt.toISOString() })
    expect(sent.body.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(ReportReceiptSchema.safeParse(sent.body).success).toBe(true)
  })

  it.each(ReportReasonSchema.options)('takes the reason %s', async reason => {
    const [reporter, target] = [await h.user(), await h.user()]
    expect((await submit(reporter, reportAbout(target.id, { reason }))).status).toBe(201)
    expect((await stored()).map(row => row.reason)).toEqual([reason])
  })

  it('takes an empty context, and one of exactly 1000 characters where an emoji counts as one', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    expect((await submit(reporter, reportAbout(target.id, { context: '' }))).status).toBe(201)
    expect((await submit(reporter, reportAbout(target.id, { context: '🌱'.repeat(1000) }))).status).toBe(201)
    expect((await stored()).map(row => row.context)).toEqual(['', '🌱'.repeat(1000)])
  })

  it.each([
    ['a field it does not know', { extra: true }],
    ['a missing context', { context: undefined }],
    ['a context that is not text', { context: 7 }],
    ['a context of 1001 characters', { context: 'x'.repeat(1001) }],
    ['a context of 1001 emoji', { context: '🌱'.repeat(1001) }],
    ['a context with a NUL character', { context: 'before\0after' }],
    ['a context with half a surrogate pair', { context: 'before\uD83Cafter' }],
    ['a reason outside the list', { reason: 'Spam' }],
    ['a reason in the wrong case', { reason: 'harassment' }],
    ['a request id that is not a uuid', { requestId: 'first-report' }],
    ['a target id that is not a uuid', { targetId: 'someone' }],
  ])('refuses %s', async (_what, changes) => {
    const [reporter, target] = [await h.user(), await h.user()]
    const refused = await submit(reporter, { ...reportAbout(target.id), ...changes })
    expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
    expect(await stored()).toEqual([])
  })

  it('is refused about oneself', async () => {
    const reporter = await h.user()
    const refused = await submit(reporter, reportAbout(reporter.id))
    expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_target'])
    expect(await stored()).toEqual([])
  })

  it('takes a report about anyone, and answers the same whether or not the account exists or has blocked the reporter', async () => {
    const [reporter, stranger, blocker, blocked] = [await h.user(), await h.user(), await h.user(), await h.user()]
    await f.block(blocker, reporter)
    await f.block(reporter, blocked)
    for (const targetId of [stranger.id, blocker.id, blocked.id, NOBODY]) {
      const report = reportAbout(targetId)
      const sent = await submit(reporter, report)
      expect(answer(sent)).toEqual({ status: 201, body: { id: expect.any(String), requestId: report.requestId, targetId, receivedAt: expect.any(String) } })
    }
    expect((await stored()).map(row => row.targetId).sort()).toEqual([stranger.id, blocker.id, blocked.id, NOBODY].sort())
  })

  it('tells nobody: no event, no notification, and nothing the reported person can read', async () => {
    const [reporter, target] = [await f.onboarded(), await f.onboarded()]
    await f.connect(reporter, target)
    await f.device(target)
    const report = reportAbout(target.id)
    expect((await submit(reporter, report)).status).toBe(201)
    expect(publish).not.toHaveBeenCalled()
    expect(await h.db.select().from(pushOutbox)).toEqual([])
    expect((await receiptOf(target, report.requestId)).status).toBe(404)
  })
})

describe('sending a report again', () => {
  it('answers with the first receipt and stores nothing new', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    const report = reportAbout(target.id)
    const first = await submit(reporter, report)
    const again = await submit(reporter, report)
    // The ids are the same ones however they are written.
    const shouted = await submit(reporter, { ...report, requestId: report.requestId.toUpperCase(), targetId: target.id.toUpperCase() })
    expect(first.status).toBe(201)
    expect(answer(again)).toEqual(answer(first))
    expect(answer(shouted)).toEqual(answer(first))
    expect(await stored()).toHaveLength(1)
  })

  it.each([
    ['other words', { context: 'They would not stop messaging me!' }],
    ['another reason', { reason: 'Other' as const }],
    ['another person', { targetId: NOBODY }],
  ])('is refused when the same id carries %s', async (_what, changes) => {
    const [reporter, target] = [await h.user(), await h.user()]
    const report = reportAbout(target.id)
    await submit(reporter, report)
    const refused = await submit(reporter, { ...report, ...changes })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'request_conflict'])
    expect((await stored()).map(({ targetId, reason, context }) => ({ targetId, reason, context })))
      .toEqual([{ targetId: target.id, reason: report.reason, context: report.context }])
  })

  it('keeps the ids of one reporter apart from those of another', async () => {
    const [one, other, target] = [await h.user(), await h.user(), await h.user()]
    const report = reportAbout(target.id)
    const mine = await submit(one, report)
    const theirs = await submit(other, { ...report, context: 'Something else entirely.' })
    expect([mine.status, theirs.status]).toEqual([201, 201])
    expect(theirs.body.id).not.toBe(mine.body.id)
    expect(await stored()).toHaveLength(2)
  })

  it('stores one report when the same one arrives twice at the same moment', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    for (let round = 0; round < 4; round++) {
      const report = reportAbout(target.id)
      const [first, second] = await Promise.all([submit(reporter, report), submit(reporter, report)])
      expect(first.status).toBe(201)
      expect(answer(second)).toEqual(answer(first))
    }
    expect(await stored()).toHaveLength(4)
  })
})

describe('the limit on reports', () => {
  it('refuses the sixth report within an hour and says when the next one may be sent', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    const sent = []
    for (let count = 0; count < 5; count++) sent.push(await submit(reporter, reportAbout(target.id)))
    expect(sent.map(response => response.status)).toEqual([201, 201, 201, 201, 201])

    const refused = await submit(reporter, reportAbout(NOBODY))
    expect([refused.status, refused.body.error.code]).toEqual([429, 'report_limit'])
    const details = ReportLimitDetailsSchema.parse(refused.body.error.details)
    expect(details.availableAt).toBe(new Date(Date.parse(sent[0]!.body.receivedAt) + HOUR).toISOString())
    const retryAfter = Number(refused.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(3590)
    expect(retryAfter).toBeLessThanOrEqual(3600)
    expect(await stored()).toHaveLength(5)
  })

  it('refuses the twenty-first report within 24 hours', async () => {
    const reporter = await h.user()
    // One an hour, the newest two hours ago, so the hour is empty and the day is full.
    const earlier = await sentAgo(reporter, ...times(20, index => (index + 2) * HOUR))
    const refused = await submit(reporter, reportAbout(NOBODY))
    expect([refused.status, refused.body.error.code]).toEqual([429, 'report_limit'])
    expect(refused.body.error.details).toEqual({ availableAt: new Date(earlier[19]!.receivedAt.getTime() + 24 * HOUR).toISOString() })
    const retryAfter = Number(refused.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(3 * 3600 - 10)
    expect(retryAfter).toBeLessThanOrEqual(3 * 3600)
    expect(await stored()).toHaveLength(20)
  })

  it('lets reports through again once the older ones have left the hour and the day', async () => {
    const reporter = await h.user()
    await sentAgo(reporter, ...times(5, () => 61 * MINUTE), ...times(15, () => 25 * HOUR))
    expect((await submit(reporter, reportAbout(NOBODY))).status).toBe(201)
  })

  it('counts up to the limit exactly: the fifth of an hour and the twentieth of a day go through', async () => {
    const [hourly, daily] = [await h.user(), await h.user()]
    await sentAgo(hourly, ...times(4, index => (index + 1) * MINUTE))
    expect((await submit(hourly, reportAbout(NOBODY))).status).toBe(201)
    expect((await submit(hourly, reportAbout(NOBODY))).status).toBe(429)
    await sentAgo(daily, ...times(19, index => (index + 2) * HOUR))
    expect((await submit(daily, reportAbout(NOBODY))).status).toBe(201)
    expect((await submit(daily, reportAbout(NOBODY))).status).toBe(429)
  })

  it('names the later time when both the hour and the day are full', async () => {
    const [dayLater, hourLater] = [await h.user(), await h.user()]
    // The hour frees a place in 10 minutes, the day in 22 hours.
    const slow = await sentAgo(dayLater, ...times(5, index => (10 + index * 10) * MINUTE), ...times(15, () => 2 * HOUR))
    const slowRefusal = await submit(dayLater, reportAbout(NOBODY))
    expect(slowRefusal.body.error.details).toEqual({ availableAt: new Date(slow[19]!.receivedAt.getTime() + 24 * HOUR).toISOString() })
    // The day frees a place in 6 minutes, the hour in 50.
    const quick = await sentAgo(hourLater, ...times(5, index => (10 - index) * MINUTE), ...times(15, () => 24 * HOUR - 6 * MINUTE))
    const quickRefusal = await submit(hourLater, reportAbout(NOBODY))
    expect(quickRefusal.body.error.details).toEqual({ availableAt: new Date(quick[0]!.receivedAt.getTime() + HOUR).toISOString() })
    const retryAfter = Number(quickRefusal.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(50 * 60 - 10)
    expect(retryAfter).toBeLessThanOrEqual(50 * 60)
  })

  it('counts each reporter on their own, whoever the reports are about', async () => {
    const [busy, other, target] = [await h.user(), await h.user(), await h.user()]
    for (let count = 0; count < 5; count++) await submit(busy, reportAbout(target.id))
    expect((await submit(busy, reportAbout(NOBODY))).status).toBe(429)
    expect((await submit(other, reportAbout(target.id))).status).toBe(201)
  })

  it('still answers a report sent again once the limit is reached', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    const first = reportAbout(target.id)
    const receipt = await submit(reporter, first)
    for (let count = 0; count < 4; count++) await submit(reporter, reportAbout(target.id))
    expect((await submit(reporter, reportAbout(target.id))).status).toBe(429)
    expect(answer(await submit(reporter, first))).toEqual(answer(receipt))
    const refused = await submit(reporter, { ...first, context: 'Changed.' })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'request_conflict'])
  })

  it('lets one of two reports through when they arrive together for the last place', async () => {
    for (let round = 0; round < 4; round++) {
      const reporter = await h.user()
      await sentAgo(reporter, ...times(4, index => (index + 1) * MINUTE))
      const both = await Promise.all([submit(reporter, reportAbout(NOBODY)), submit(reporter, reportAbout(NOBODY))])
      expect(both.map(response => response.status).sort()).toEqual([201, 429])
      expect(await h.db.select().from(reports).where(eq(reports.reporterId, reporter.id))).toHaveLength(5)
    }
  })
})

describe('GET /api/reports/:requestId', () => {
  it('gives the reporter the receipt of a report they sent', async () => {
    const [reporter, target] = [await h.user(), await h.user()]
    const report = reportAbout(target.id)
    const sent = await submit(reporter, report)
    const read = await receiptOf(reporter, report.requestId)
    expect(answer(read)).toEqual({ status: 200, body: sent.body })
    expect((await receiptOf(reporter, report.requestId.toUpperCase())).body).toEqual(sent.body)
  })

  it('answers 404 for a report of someone else exactly as for one that was never sent', async () => {
    const [reporter, other, target] = [await h.user(), await h.user(), await h.user()]
    const report = reportAbout(target.id)
    await submit(reporter, report)
    const unknown = await receiptOf(other, crypto.randomUUID())
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'not_found'])
    expect(answer(await receiptOf(other, report.requestId))).toEqual(answer(unknown))
    expect(answer(await receiptOf(target, report.requestId))).toEqual(answer(unknown))
  })

  it('is refused for an id that is not a uuid', async () => {
    const reporter = await h.user()
    const refused = await receiptOf(reporter, 'first-report')
    expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
  })
})

describe('a report', () => {
  it('stays, with what the team needs to act on it, when the reporter, the reported person or both delete their accounts', async () => {
    const [reporter, target, bystander] = [await h.user(), await h.user(), await h.user()]
    const aboutTarget = reportAbout(target.id, { reason: 'Impersonation', context: 'This account uses my photos.' })
    const aboutBystander = reportAbout(bystander.id)
    const fromTarget = reportAbout(bystander.id, { requestId: aboutBystander.requestId, context: 'Sent under the id another reporter used.' })
    await submit(reporter, aboutTarget)
    await submit(reporter, aboutBystander)
    await submit(target, fromTarget)
    const before = await stored()

    await deleteUser(h.db, reporter.id)
    expect(await stored()).toEqual(before.map(row => (row.reporterId === reporter.id ? { ...row, reporterId: null } : row)))

    await deleteUser(h.db, target.id)
    const after = await stored()
    expect(after).toEqual(before.map(row => ({ ...row, reporterId: null })))
    expect(after.find(row => row.requestId === aboutTarget.requestId)).toMatchObject({ targetId: target.id, reason: 'Impersonation', context: 'This account uses my photos.' })
  })
})

describe('the reports routes', () => {
  it.each([
    ['POST', '/api/reports'],
    ['GET', `/api/reports/${NOBODY}`],
  ])('%s %s needs a session', async (method, path) => {
    const refused = await h.request(method, path, method === 'POST' ? { body: reportAbout(NOBODY) } : {})
    expect([refused.status, refused.body.error.code]).toEqual([401, 'unauthenticated'])
    expect(await stored()).toEqual([])
  })

  it('limit how often one person may send, apart from the limit on reports', async () => {
    const [reporter, other, target] = [await h.user(), await h.user(), await h.user()]
    const report = reportAbout(target.id)
    for (let count = 0; count < 30; count++) expect((await submit(reporter, report)).status).toBe(201)
    const refused = await submit(reporter, report)
    expect([refused.status, refused.body.error.code]).toEqual([429, 'rate_limited'])
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await receiptOf(reporter, report.requestId)).status).toBe(200)
    expect((await submit(other, reportAbout(target.id))).status).toBe(201)
  })
})
