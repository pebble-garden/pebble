import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connections } from '../../src/features/connections/client'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals() })

const ada = '00000000-0000-4000-8000-000000000001', bo = '00000000-0000-4000-8000-000000000002'
const requestFrom = (id: string) => ({ person: { id, displayName: 'Someone', photoId: null }, mode: 'friends', requestedAt: '2026-11-18T00:00:00.000Z' })
const sent = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body])

it('reads a list to its last page, in the order the API gives it', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ items: [requestFrom(ada)], nextCursor: 'a cursor/with+signs' }))
    .mockResolvedValueOnce(Response.json({ items: [requestFrom(bo)], nextCursor: null }))
  const controller = new AbortController()
  const requests = await connections.incoming(controller.signal)
  expect(requests.map(request => request.person.id)).toEqual([ada, bo])
  expect(sent()).toEqual([
    ['GET', '/api/connections/requests/incoming?limit=100', undefined],
    ['GET', '/api/connections/requests/incoming?limit=100&cursor=a%20cursor%2Fwith%2Bsigns', undefined],
  ])
  expect(fetchMock.mock.calls.every(([, request]) => request.signal === controller.signal)).toBe(true)
})

it('reads the other lists, the allowance and the state between two people from their own routes', async () => {
  fetchMock.mockImplementation(async (url: string) => Response.json(
    url.includes('/allowance') ? { limit: 10, used: 10, remaining: 0, availableAt: '2026-11-19T00:00:00.000Z' }
      : url.endsWith(ada) ? { status: 'incoming', conversationId: null }
        : { items: [], nextCursor: null }))
  expect(await connections.sent()).toEqual([])
  expect(await connections.connected()).toEqual([])
  expect(await connections.allowance()).toMatchObject({ remaining: 0 })
  expect(await connections.state(ada)).toEqual({ status: 'incoming', conversationId: null })
  expect(sent().map(([, url]) => url)).toEqual([
    '/api/connections/requests/sent?limit=100', '/api/connections?limit=100', '/api/connections/requests/allowance', `/api/connections/${ada}`,
  ])
})

it('accepts with a POST that answers with the conversation, and removes with DELETEs that answer with nothing', async () => {
  const conversationId = '00000000-0000-4000-8000-00000000000c'
  fetchMock.mockImplementation(async (_url: string, request: RequestInit) => (request.method === 'POST'
    ? Response.json({ status: 'connected', conversationId })
    : new Response(null, { status: 204 })))
  expect(await connections.accept(ada)).toEqual({ status: 'connected', conversationId })
  expect(await connections.decline(ada)).toBeNull()
  expect(await connections.cancel(ada)).toBeNull()
  expect(await connections.disconnect(ada)).toBeNull()
  expect(sent()).toEqual([
    ['POST', `/api/connections/requests/incoming/${ada}/accept`, undefined],
    ['DELETE', `/api/connections/requests/incoming/${ada}`, undefined],
    ['DELETE', `/api/connections/requests/sent/${ada}`, undefined],
    ['DELETE', `/api/connections/${ada}`, undefined],
  ])
})

it('fails with the API\'s reason when a request has been accepted in the meantime', async () => {
  fetchMock.mockResolvedValue(Response.json({ error: { code: 'request_already_accepted', message: 'This request has already been accepted.' } }, { status: 409 }))
  await expect(connections.cancel(ada)).rejects.toMatchObject({ status: 409, code: 'request_already_accepted', message: 'This request has already been accepted.' })
})
