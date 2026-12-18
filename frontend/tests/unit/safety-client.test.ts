import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { safetyClient } from '../../src/features/account/safety-client'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals() })

const id = 'a1111111-0000-4000-8000-000000000001'
const other = 'b2222222-0000-4000-8000-000000000002'
const report = { requestId: id, targetId: other, reason: 'Other' as const, context: ' Exact\nwords 🪨 ' }
const receipt = { id: other, requestId: id, targetId: other, receivedAt: '2026-12-01T10:00:00.000Z' }
const sent = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body])
const refusal = (status: number, code: string, message: string, headers?: Record<string, string>) => Response.json({ error: { code, message } }, { status, headers })

it('reads the whole list of blocks, one page after another', async () => {
  const [first, second] = [{ userId: id, displayName: 'Ana', blockedAt: '2026-12-02T10:00:00.000Z' }, { userId: other, displayName: null, blockedAt: '2026-12-01T10:00:00.000Z' }]
  fetchMock.mockResolvedValueOnce(Response.json({ items: [first], nextCursor: 'next page+/=' }))
    .mockResolvedValueOnce(Response.json({ items: [second], nextCursor: null }))
  await expect(safetyClient.blocks()).resolves.toEqual([first, second])
  expect(sent()).toEqual([['GET', '/api/blocks?limit=100', undefined], ['GET', '/api/blocks?limit=100&cursor=next%20page%2B%2F%3D', undefined]])
})

it('stops reading the list when a page fails or the request is cancelled', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ items: [], nextCursor: 'more' })).mockResolvedValueOnce(refusal(400, 'invalid_cursor', 'This page link is not valid.'))
  await expect(safetyClient.blocks()).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' })
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(safetyClient.blocks(cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('reads, places and lifts the block on one person', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ userId: id, blocked: false }))
    .mockResolvedValueOnce(Response.json({ userId: id, blocked: true }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  await expect(safetyClient.blockState(id)).resolves.toEqual({ userId: id, blocked: false })
  await expect(safetyClient.block(id)).resolves.toEqual({ userId: id, blocked: true })
  await expect(safetyClient.unblock(id)).resolves.toBeNull()
  expect(sent()).toEqual([['GET', `/api/blocks/${id}`, undefined], ['PUT', `/api/blocks/${id}`, undefined], ['DELETE', `/api/blocks/${id}`, undefined]])
})

it('sends a report as written and reads its receipt by the request id', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(receipt, { status: 201 })).mockResolvedValueOnce(Response.json(receipt))
  await expect(safetyClient.report(report)).resolves.toEqual(receipt)
  await expect(safetyClient.receipt(id)).resolves.toEqual(receipt)
  expect(sent()).toEqual([['POST', '/api/reports', JSON.stringify(report)], ['GET', `/api/reports/${id}`, undefined]])
})

it('passes on what the API refuses, with its code, its message and the wait', async () => {
  fetchMock.mockResolvedValueOnce(refusal(429, 'report_limit', 'You have sent 5 reports in the last hour. Try again later.', { 'Retry-After': '1800' }))
    .mockResolvedValueOnce(refusal(404, 'not_found', 'No report was received under this id.'))
    .mockResolvedValueOnce(refusal(404, 'not_found', 'This account does not exist.'))
    .mockResolvedValueOnce(Response.json({ userId: id, blocked: 'perhaps' }))
  await expect(safetyClient.report(report)).rejects.toMatchObject({ status: 429, code: 'report_limit', message: 'You have sent 5 reports in the last hour. Try again later.', retryAfterSeconds: 1800 })
  await expect(safetyClient.receipt(id)).rejects.toMatchObject({ status: 404, code: 'not_found' })
  await expect(safetyClient.block(id)).rejects.toMatchObject({ status: 404, message: 'This account does not exist.' })
  await expect(safetyClient.blockState(id)).rejects.toMatchObject({ status: 200, code: 'invalid_response' })
})
