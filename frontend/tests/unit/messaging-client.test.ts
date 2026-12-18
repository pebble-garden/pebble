import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSession, endSession } from '../../src/auth/session-store'
import { messaging } from '../../src/features/messaging/client'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals(); endSession() })

const me = '00000000-0000-4000-8000-00000000000a', chat = '00000000-0000-4000-8000-00000000000c'
const message = { id: '00000000-0000-4000-8000-000000000101', conversationId: chat, seq: 1, senderId: me, body: 'Hello', createdAt: '2026-11-18T00:00:00.000Z' }
const sent = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body])

it('reads the inbox and a conversation\'s messages fifty at a time, from the cursor it is given', async () => {
  fetchMock.mockImplementation(async () => Response.json({ items: [], nextCursor: null }))
  await messaging.inbox(null)
  await messaging.inbox('next/page')
  await messaging.messages(chat, null)
  await messaging.messages(chat, 'older')
  expect(sent()).toEqual([
    ['GET', '/api/conversations?limit=50', undefined],
    ['GET', '/api/conversations?limit=50&cursor=next%2Fpage', undefined],
    ['GET', `/api/conversations/${chat}/messages?limit=50`, undefined],
    ['GET', `/api/conversations/${chat}/messages?limit=50&cursor=older`, undefined],
  ])
})

it('sends a message with its request id, records a read position and answers with what the API stored', async () => {
  const requestId = '00000000-0000-4000-8000-000000000201'
  fetchMock.mockImplementation(async (url: string) => (url.endsWith('/read') ? Response.json({ lastReadSeq: 1 }) : Response.json(message, { status: 201 })))
  expect(await messaging.send(chat, { body: 'Hello', requestId })).toEqual(message)
  expect(await messaging.markRead(chat, 1)).toEqual({ lastReadSeq: 1 })
  expect(sent()).toEqual([
    ['POST', `/api/conversations/${chat}/messages`, JSON.stringify({ body: 'Hello', requestId })],
    ['POST', `/api/conversations/${chat}/read`, JSON.stringify({ seq: 1 })],
  ])
})

it('says who is typing only for the account that was typing', async () => {
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))
  setSession({ user: { id: me, email: 'me@example.test' }, access_token: 'token' })
  const signal = new AbortController().signal
  expect(await messaging.typing(chat, true, { expectedUserId: me, signal })).toBeNull()
  expect(sent()).toEqual([['POST', `/api/conversations/${chat}/typing`, JSON.stringify({ typing: true })]])
  endSession()
  await expect(messaging.typing(chat, false, { expectedUserId: me, signal })).rejects.toMatchObject({ code: 'session_changed' })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('rejects an answer that is not the contract\'s', async () => {
  fetchMock.mockImplementation(async () => Response.json({ items: [{ ...message, sender_id: me, senderId: undefined }], nextCursor: null }))
  await expect(messaging.messages(chat, null)).rejects.toMatchObject({ code: 'invalid_response' })
})
