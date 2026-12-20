import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { authorizedRequest } from '../../src/auth/authorizedRequest'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const schema = z.object({ status: z.literal('connected') }).strict()
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals() })

it('sends JSON with the browser session cookie and checks the answer against the schema', async () => {
  fetchMock.mockResolvedValue(Response.json({ status: 'connected' }))
  const controller = new AbortController()
  await expect(authorizedRequest('/api/connections/person', schema, { body: {}, signal: controller.signal })).resolves.toEqual({ status: 'connected' })
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/connections/person', {
    method: 'POST', signal: controller.signal, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
})

it('reads with GET when there is no body and keeps an explicit method', async () => {
  fetchMock.mockImplementation(async () => Response.json({ status: 'connected' }))
  await authorizedRequest('/api/connections/person', schema)
  await authorizedRequest('/api/connections/person', schema, { method: 'DELETE' })
  await authorizedRequest('/api/connections/person', schema, { method: 'PUT', body: null })
  expect(fetchMock.mock.calls.map(([, request]) => [request.method, request.headers, request.body])).toEqual([
    ['GET', {}, undefined], ['DELETE', {}, undefined], ['PUT', { 'Content-Type': 'application/json' }, 'null'],
  ])
})

it('sends a file or a form as it is and returns a non-JSON answer as a blob', async () => {
  const photo = new File(['jpeg bytes'], 'me.jpg', { type: 'image/jpeg' })
  const form = new FormData()
  fetchMock.mockImplementation(async () => new Response('jpeg bytes', { headers: { 'Content-Type': 'image/jpeg' } }))
  const answer = await authorizedRequest('/api/photos', 'blob', { method: 'PUT', body: photo })
  await authorizedRequest('/api/photos', 'blob', { body: form })
  expect(fetchMock.mock.calls.map(([, request]) => [request.method, request.headers, request.body])).toEqual([['PUT', {}, photo], ['POST', {}, form]])
  expect([answer.type, await answer.text()]).toEqual(['image/jpeg', 'jpeg bytes'])
})

it('reads an empty answer as null and refuses one that is not JSON or does not fit the schema', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response('<!doctype html>'))
    .mockResolvedValueOnce(Response.json({ status: 'invented' }))
  await expect(authorizedRequest('/api/conversations/chat/leave', z.null(), { body: {} })).resolves.toBeNull()
  await expect(authorizedRequest('/api/conversations/chat/leave', z.unknown())).rejects.toMatchObject({ status: 200, code: 'invalid_response' })
  await expect(authorizedRequest('/api/connections/person', schema)).rejects.toMatchObject({ status: 200, code: 'invalid_response', message: 'Received an unexpected response. Try again.' })
})

it('reports a feature error with its code, message, details and wait', async () => {
  const error = { code: 'rate_limited', message: 'Too many attempts. Please wait and try again.', details: { retryAfterSeconds: 41.2 } }
  fetchMock.mockResolvedValue(Response.json({ error }, { status: 429, headers: { 'Retry-After': '42' } }))
  await expect(authorizedRequest('/api/connections/person', schema)).rejects.toMatchObject({ name: 'Error', status: 429, ...error, retryAfterSeconds: 42 })
})

it('reports a Better Auth error the same way, with or without a code', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ message: 'Email is the same' }, { status: 400 }))
  await expect(authorizedRequest('/api/auth/sign-in/email', schema, { body: {} })).rejects.toMatchObject({ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password', retryAfterSeconds: undefined })
  await expect(authorizedRequest('/api/auth/change-email', schema, { body: {} })).rejects.toMatchObject({ status: 400, code: 'unknown', message: 'Email is the same' })
})

it('tells an answer without an error body from a request that got no answer', async () => {
  fetchMock.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 })).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(authorizedRequest('/api/connections/person', schema)).rejects.toMatchObject({ status: 502, code: 'invalid_response', message: 'This service is unavailable. Try again.' })
  await expect(authorizedRequest('/api/connections/person', schema)).rejects.toMatchObject({ status: 0, code: 'network', message: 'This service is unavailable. Try again.' })
})

it('never sends a cancelled request and passes a later cancellation through', async () => {
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(authorizedRequest('/api/push/devices', z.null(), { method: 'DELETE', signal: cancelled.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetchMock).not.toHaveBeenCalled()

  // Serializing the body can run the caller's code, so cancellation is checked after it.
  const during = new AbortController()
  const body = { toJSON() { during.abort(); return { token: 'fixture-token' } } }
  await expect(authorizedRequest('/api/push/devices', z.null(), { body, signal: during.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetchMock).not.toHaveBeenCalled()

  const late = new AbortController()
  const reason = new DOMException('Aborted', 'AbortError')
  fetchMock.mockImplementation(async () => { late.abort(reason); throw reason })
  await expect(authorizedRequest('/api/connections/person', schema, { signal: late.signal })).rejects.toBe(reason)
})
