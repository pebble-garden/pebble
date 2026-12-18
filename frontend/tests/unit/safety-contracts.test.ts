// @vitest-environment node
import { expect, it } from 'vitest'
import { BlockListSchema, BlockStateSchema } from '../../../shared/blocks'
import { ReportLimitDetailsSchema, ReportReceiptSchema, SubmitReportSchema } from '../../../shared/reports'

const id = 'a0000000-0000-4000-8000-000000000001'
const at = '2026-12-01T10:00:00.250Z'

it('reads a block as the person, their name and the moment, and keeps nothing else an answer might carry', () => {
  expect(BlockListSchema.parse({ items: [{ userId: id.toUpperCase(), displayName: 'A name', blockedAt: at, extra: 1 }], nextCursor: null }))
    .toEqual({ items: [{ userId: id, displayName: 'A name', blockedAt: at }], nextCursor: null })
  expect(BlockStateSchema.parse({ userId: id, blocked: true, blockedBy: true })).toEqual({ userId: id, blocked: true })
  for (const state of [{ userId: id }, { userId: 'someone', blocked: true }, { userId: id, blocked: 'yes' }]) expect(BlockStateSchema.safeParse(state).success).toBe(false)
  for (const list of [{ items: [] }, { items: [{ userId: id, displayName: null, blockedAt: null }], nextCursor: null }, { items: [{ userId: id, displayName: null, blockedAt: 'yesterday' }], nextCursor: null }, { items: [{ userId: id, blockedAt: at }], nextCursor: null }]) {
    expect(BlockListSchema.safeParse(list).success).toBe(false)
  }
})

it('takes a report as written: the exact words, one of the five reasons, at most 1000 characters', () => {
  const report = { requestId: id, targetId: id, reason: 'Other', context: ' Exact\ncontext 🪨 ' }
  expect(SubmitReportSchema.parse(report)).toEqual(report)
  expect(SubmitReportSchema.parse({ ...report, requestId: id.toUpperCase(), context: '' })).toEqual({ ...report, context: '' })
  expect(SubmitReportSchema.safeParse({ ...report, context: '🪨'.repeat(1000) }).success).toBe(true)
  expect(SubmitReportSchema.safeParse({ ...report, context: '🪨'.repeat(1001) }).success).toBe(false)
  for (const context of ['\0', 'a\0b', '\ud800', '\udc00', 'a\ud83cb', 7, null]) expect(SubmitReportSchema.safeParse({ ...report, context }).success).toBe(false)
  for (const reason of ['Spam', 'other', '']) expect(SubmitReportSchema.safeParse({ ...report, reason }).success).toBe(false)
  for (const extra of [{ reporterId: id }, { status: 'resolved' }, { blocked: true }]) expect(SubmitReportSchema.safeParse({ ...report, ...extra }).success).toBe(false)
})

it('reads a receipt as proof of arrival only, without the reason or the reporter’s words', () => {
  const receipt = { id, requestId: id, targetId: id, receivedAt: at }
  expect(ReportReceiptSchema.parse({ ...receipt, reason: 'Other', context: 'Their words', status: 'resolved' })).toEqual(receipt)
  expect(ReportReceiptSchema.safeParse({ ...receipt, receivedAt: 'yesterday' }).success).toBe(false)
  expect(ReportReceiptSchema.safeParse({ id, requestId: id, receivedAt: at }).success).toBe(false)
  expect(ReportLimitDetailsSchema.parse({ availableAt: at })).toEqual({ availableAt: at })
  expect(ReportLimitDetailsSchema.safeParse({}).success).toBe(false)
})
