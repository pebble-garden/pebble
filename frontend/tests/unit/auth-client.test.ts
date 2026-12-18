import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as auth from '../../src/auth/auth-client'
import { endSession, rememberSessionToken, sessionState, sessionToken, setSession } from '../../src/auth/session-store'

const platform = vi.hoisted(() => ({ native: false }))
vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => platform.native }))

// A stand-in for the API: `answers` maps "METHOD path" to what it sends back.
type Answer = Response | (() => Response | Promise<Response>)
const answers = new Map<string, Answer>()
const fetchMock = vi.fn(async (url: string, request: RequestInit) => {
  const answer = answers.get(`${request.method} ${url.split('?')[0]}`)
  if (!answer) throw new TypeError('Failed to fetch')
  return typeof answer === 'function' ? answer() : answer.clone()
})
const calls = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body === undefined ? undefined : JSON.parse(String(request.body))])
const refused = (status: number, code: string, headers?: Record<string, string>) => Response.json({ code, message: `Better Auth says ${code}` }, { status, headers })
const signedIn = (id: string) => Response.json({ session: { id: `session-${id}` }, user: { id, email: `${id}@example.test` } })
const session = (id: string) => ({ user: { id, email: `${id}@example.test` }, access_token: id })

beforeEach(() => {
  platform.native = false
  localStorage.clear()
  answers.clear()
  answers.set('GET /api/auth/get-session', Response.json(null))
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { endSession(); vi.unstubAllGlobals() })

it('signs in, then asks the API who the session belongs to', async () => {
  answers.set('POST /api/auth/sign-in/email', Response.json({ token: 'never-read', user: { id: 'account-a' } }))
  answers.set('GET /api/auth/get-session', signedIn('account-a'))
  await auth.signIn('a@example.test', 'correct horse battery')
  expect(calls()).toEqual([
    ['POST', '/api/auth/sign-in/email', { email: 'a@example.test', password: 'correct horse battery' }],
    ['GET', '/api/auth/get-session', undefined],
  ])
  expect(sessionState().session).toEqual(session('account-a'))
})

it.each([
  [401, 'INVALID_EMAIL_OR_PASSWORD', 'Could not sign in. Check your email and password.'],
  [403, 'EMAIL_NOT_VERIFIED', 'Confirm your email before signing in. The link is in your inbox.'],
  [403, 'USER_BANNED', 'This account is suspended.'],
  [500, 'SOMETHING_NEW', 'Could not sign in. Try again.'],
])('explains a refused sign-in: %i %s', async (status, code, message) => {
  answers.set('POST /api/auth/sign-in/email', refused(status, code))
  const failure = await auth.signIn('a@example.test', 'wrong password').catch((error: unknown) => error)
  expect(failure).toMatchObject({ status, code, message })
  expect(auth.authErrorCode(failure)).toBe(code)
  expect(sessionState().session).toBeNull()
})

it('says how long to wait when the API limits attempts', async () => {
  for (const [header, message] of [
    ['1', 'Too many attempts. Try again in 1 second.'],
    ['45', 'Too many attempts. Try again in 45 seconds.'],
    ['60', 'Too many attempts. Try again in 1 minute.'],
    ['241', 'Too many attempts. Try again in 5 minutes.'],
    [undefined, 'Too many attempts. Wait a few minutes and try again.'],
  ] as const) {
    answers.set('POST /api/auth/sign-in/email', refused(429, 'RATE_LIMITED', header ? { 'Retry-After': header } : undefined))
    await expect(auth.signIn('a@example.test', 'correct horse battery')).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED', message })
  }
})

it('reports a lost connection and a session the browser did not keep', async () => {
  await expect(auth.signIn('a@example.test', 'correct horse battery')).rejects.toMatchObject({ code: 'network', message: 'Could not reach Pebble. Check your connection and try again.' })
  answers.set('POST /api/auth/sign-in/email', Response.json({}))
  await expect(auth.signIn('a@example.test', 'correct horse battery')).rejects.toMatchObject({ code: 'session_not_kept', message: expect.stringMatching(/did not keep the session/) })
})

it('sends each account request the way the API expects it', async () => {
  setSession(session('account-a'))
  answers.set('GET /api/auth/get-session', signedIn('account-a'))
  for (const path of ['/sign-up/email', '/send-verification-email', '/request-password-reset', '/reset-password', '/change-password', '/change-email']) {
    answers.set(`POST /api/auth${path}`, Response.json({ status: true }))
  }
  await auth.signUp('new@example.test', 'correct horse battery')
  await auth.resendConfirmation('new@example.test')
  await auth.requestPasswordReset('a@example.test')
  await auth.resetPassword('reset-token', 'a brand new password')
  await auth.changePassword('correct horse battery', 'a brand new password')
  await auth.changeEmail('next@example.test')
  expect(calls().filter(([method]) => method === 'POST')).toEqual([
    ['POST', '/api/auth/sign-up/email', { name: '', email: 'new@example.test', password: 'correct horse battery' }],
    ['POST', '/api/auth/send-verification-email', { email: 'new@example.test' }],
    ['POST', '/api/auth/request-password-reset', { email: 'a@example.test' }],
    ['POST', '/api/auth/reset-password', { token: 'reset-token', newPassword: 'a brand new password' }],
    ['POST', '/api/auth/change-password', { currentPassword: 'correct horse battery', newPassword: 'a brand new password', revokeOtherSessions: true }],
    ['POST', '/api/auth/change-email', { newEmail: 'next@example.test' }],
  ])
  // A reset or a password change replaces sessions, so each one is followed by a check.
  expect(calls().filter(([method]) => method === 'GET')).toHaveLength(2)
})

it.each([
  ['a wrong current password', () => auth.changePassword('wrong', 'a brand new password'), 'POST /api/auth/change-password', refused(400, 'INVALID_PASSWORD'), 'Your current password is not correct.'],
  ['an account without a password', () => auth.changePassword('any', 'a brand new password'), 'POST /api/auth/change-password', refused(400, 'CREDENTIAL_ACCOUNT_NOT_FOUND'), 'This account has no password yet. Use the reset link to set one.'],
  ['a short password', () => auth.signUp('a@example.test', 'short'), 'POST /api/auth/sign-up/email', refused(400, 'PASSWORD_TOO_SHORT'), 'Use 8–128 characters for your password.'],
  ['a long password', () => auth.resetPassword('token', 'x'.repeat(129)), 'POST /api/auth/reset-password', refused(400, 'PASSWORD_TOO_LONG'), 'Use 8–128 characters for your password.'],
  ['a used reset link', () => auth.resetPassword('token', 'a brand new password'), 'POST /api/auth/reset-password', refused(400, 'INVALID_TOKEN'), 'This link was already used or has expired.'],
  ['an expired mailed link', () => auth.followEmailLink('token'), 'GET /api/auth/verify-email', refused(401, 'TOKEN_EXPIRED'), 'This link was already used or has expired.'],
  ['a link for another account', () => auth.followEmailLink('token'), 'GET /api/auth/verify-email', refused(401, 'INVALID_USER'), 'This link belongs to another account. Sign out, then open it again.'],
  ['an unknown sign-up failure', () => auth.signUp('a@example.test', 'correct horse battery'), 'POST /api/auth/sign-up/email', refused(400, 'VALIDATION_ERROR'), 'Could not create your account. Check your email and password, or try signing in.'],
  ['an unknown mail failure', () => auth.requestPasswordReset('a@example.test'), 'POST /api/auth/request-password-reset', refused(500, 'FAILED'), 'Could not send recovery email. Wait and try again.'],
])('explains %s', async (_case, action, route, answer, message) => {
  answers.set(route, answer)
  await expect(action()).rejects.toMatchObject({ message, code: await answer.clone().json().then(body => body.code) })
})

it('follows a mailed link and reports whether it signed this device in', async () => {
  answers.set('GET /api/auth/verify-email', Response.json({ status: true, user: null }))
  await expect(auth.followEmailLink('a.b c')).resolves.toBe(false)
  expect(calls()[0]).toEqual(['GET', '/api/auth/verify-email?token=a.b+c', undefined])
  answers.set('GET /api/auth/get-session', signedIn('account-a'))
  await expect(auth.followEmailLink('first-use')).resolves.toBe(true)
  // The link has done its work even when the check after it fails.
  answers.delete('GET /api/auth/get-session')
  await expect(auth.followEmailLink('offline-after')).resolves.toBe(true)
})

it('lists the ways an account can sign in', async () => {
  answers.set('GET /api/auth/list-accounts', Response.json([{ id: '1', providerId: 'credential' }, { id: '2', providerId: 'google' }, { id: '3', providerId: 'google' }]))
  await expect(auth.signInMethods()).resolves.toEqual(['credential', 'google'])
})

it('offers Google only when the API has it, asks once, and never in the native app', async () => {
  answers.set('GET /api/auth/providers', Response.json({ google: true }))
  platform.native = true
  await expect(auth.googleAvailable()).resolves.toBe(false)
  expect(fetchMock).not.toHaveBeenCalled()
  platform.native = false
  await expect(auth.googleAvailable()).resolves.toBe(true)
  await expect(auth.googleAvailable()).resolves.toBe(true)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('leaves for Google with the page to come back to', async () => {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  answers.set('POST /api/auth/sign-in/social', Response.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?state=x', redirect: true }))
  await auth.signInWithGoogle('/events?category=Music')
  expect(calls()).toEqual([['POST', '/api/auth/sign-in/social', { provider: 'google', callbackURL: '/events?category=Music' }]])
  expect(assign).toHaveBeenCalledExactlyOnceWith('https://accounts.google.com/o/oauth2/v2/auth?state=x')
  answers.set('POST /api/auth/sign-in/social', refused(404, 'PROVIDER_NOT_FOUND'))
  await expect(auth.signInWithGoogle('/')).rejects.toMatchObject({ message: 'Google sign-in is unavailable.' })
})

it('signs out through the API, and a browser stays signed in when that fails', async () => {
  setSession(session('account-a'))
  await expect(auth.signOut()).rejects.toMatchObject({ code: 'network' })
  expect(sessionState().session).toEqual(session('account-a'))
  answers.set('POST /api/auth/sign-out', refused(500, 'FAILED'))
  await expect(auth.signOut()).rejects.toMatchObject({ message: 'Could not sign out. Try again.' })
  expect(sessionState().session).toEqual(session('account-a'))
  answers.set('POST /api/auth/sign-out', Response.json({ success: true }))
  await auth.signOut()
  expect(sessionState().session).toBeNull()
})

it('signs the native app out even when the API cannot be reached', async () => {
  platform.native = true
  setSession(session('account-a'))
  rememberSessionToken('token-a.signature')
  await auth.signOut()
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/auth/sign-out', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token-a.signature' }) }))
  expect([sessionState().session, sessionToken()]).toEqual([null, null])
})

it('runs session checks one after another, so a caller never gets an answer older than its call', async () => {
  const pending: Array<(response: Response) => void> = []
  answers.set('GET /api/auth/get-session', () => new Promise<Response>(resolve => { pending.push(resolve) }))
  const first = auth.refreshSession(), second = auth.refreshSession()
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  pending[0](signedIn('account-a'))
  await first
  expect(sessionState().session).toEqual(session('account-a'))
  await vi.waitFor(() => expect(pending).toHaveLength(2))
  pending[1](Response.json(null))
  await second
  expect(sessionState().session).toBeNull()
})
