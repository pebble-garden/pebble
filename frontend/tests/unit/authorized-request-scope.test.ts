import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { authorizedRequest } from '../../src/auth/authorizedRequest'
import { endSession, rememberSessionToken, sessionState, sessionToken, setSession, subscribeSession, type Session } from '../../src/auth/session-store'

const platform = vi.hoisted(() => ({ native: false }))
vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => `https://api.fixture.invalid${path}`, isNative: () => platform.native }))

const account = (id: string): Session => ({ user: { id, email: `${id}@example.test` }, access_token: id })
const signedOut = (code = 'unauthenticated') => Response.json(
  code === 'unauthenticated' ? { error: { code, message: 'Sign in to continue.' } } : { code, message: 'Unauthorized' },
  { status: 401 },
)
const fetchMock = vi.fn()
beforeEach(() => {
  platform.native = false
  localStorage.clear()
  setSession(account('account-a'))
  fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { endSession(); vi.unstubAllGlobals() })

it.each(['account-b', null])('does not send work started for one account while %s is signed in', async owner => {
  setSession(owner ? account(owner) : null)
  const options = { method: 'POST', body: { token: 'fixture-token' }, expectedUserId: 'account-a' }
  await expect(authorizedRequest('/api/push/devices', z.null(), options)).rejects.toMatchObject({ status: 0, code: 'session_changed', message: 'The account session has changed. Please try again.' })
  expect(fetchMock).not.toHaveBeenCalled()
})

it('sends work for the expected account, and any work that names no account', async () => {
  await expect(authorizedRequest('/api/push/devices', z.null(), { body: { token: 'fixture-token' }, expectedUserId: 'account-a' })).resolves.toBeNull()
  setSession(null)
  await expect(authorizedRequest('/api/events', z.null())).resolves.toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('ends the session once when requests learn that it is gone, and tells the other tabs', async () => {
  const heard = vi.fn(), announced = vi.spyOn(Storage.prototype, 'setItem')
  const unsubscribe = subscribeSession(heard)
  fetchMock.mockImplementation(async () => signedOut())
  const failures = await Promise.allSettled([authorizedRequest('/api/garden', z.null()), authorizedRequest('/api/connections', z.null())])
  expect(failures.map(failure => failure.status === 'rejected' && failure.reason.code)).toEqual(['unauthenticated', 'unauthenticated'])
  expect(sessionState()).toEqual({ session: null, ready: true })
  expect(heard).toHaveBeenCalledOnce()
  expect(announced.mock.calls.map(([key]) => key)).toEqual(['pebble.session.changed'])
  unsubscribe()
  announced.mockRestore()
})

it('treats the session check of an auth route alike, and no other 401 or status', async () => {
  fetchMock.mockResolvedValueOnce(signedOut('INVALID_EMAIL_OR_PASSWORD'))
    .mockResolvedValueOnce(Response.json({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } }, { status: 403 }))
  await expect(authorizedRequest('/api/auth/sign-in/email', z.null(), { body: {} })).rejects.toMatchObject({ code: 'INVALID_EMAIL_OR_PASSWORD' })
  await expect(authorizedRequest('/api/garden', z.null())).rejects.toMatchObject({ status: 403 })
  expect(sessionState().session).toEqual(account('account-a'))
  fetchMock.mockResolvedValueOnce(signedOut('UNAUTHORIZED'))
  await expect(authorizedRequest('/api/auth/change-password', z.null(), { body: {} })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  expect(sessionState().session).toBeNull()
})

it('does not let a late 401 end the session of a newer sign-in', async () => {
  let answer!: (response: Response) => void
  fetchMock.mockReturnValue(new Promise<Response>(resolve => { answer = resolve }))
  const request = authorizedRequest('/api/garden', z.null())
  setSession(account('account-b'))
  answer(signedOut())
  await expect(request).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(sessionState().session).toEqual(account('account-b'))
})

it('identifies the native app by its stored token alone and keeps a newly issued one', async () => {
  platform.native = true
  rememberSessionToken('token-a.signature')
  fetchMock.mockResolvedValue(new Response(null, { status: 204, headers: { 'set-auth-token': 'token-b.signature' } }))
  await authorizedRequest('/api/auth/sign-in/email', z.null(), { body: { email: 'a@example.test' } })
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://api.fixture.invalid/api/auth/sign-in/email', expect.objectContaining({
    credentials: 'omit', headers: { Authorization: 'Bearer token-a.signature', 'Content-Type': 'application/json' },
  }))
  expect(sessionToken()).toBe('token-b.signature')
})

it('sends no bearer and keeps no token in a browser', async () => {
  rememberSessionToken('left-by-another-build')
  fetchMock.mockResolvedValue(new Response(null, { status: 204, headers: { 'set-auth-token': 'token-b.signature' } }))
  await authorizedRequest('/api/garden', z.null())
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin', headers: {} })
  expect(sessionToken()).toBe('left-by-another-build')
})

it('forgets the native token with the session, but not a token issued since the request left', async () => {
  platform.native = true
  rememberSessionToken('token-a.signature')
  let answer!: (response: Response) => void
  fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { answer = resolve }))
  const stale = authorizedRequest('/api/garden', z.null())
  rememberSessionToken('token-b.signature')
  answer(new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } }), { status: 401, headers: { 'set-auth-token': 'token-c.signature' } }))
  await expect(stale).rejects.toMatchObject({ code: 'unauthenticated' })
  expect([sessionToken(), sessionState().session]).toEqual(['token-b.signature', account('account-a')])

  fetchMock.mockResolvedValueOnce(signedOut())
  await expect(authorizedRequest('/api/garden', z.null())).rejects.toMatchObject({ code: 'unauthenticated' })
  expect([sessionToken(), sessionState().session]).toEqual([null, null])
})
