import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as auth from '../../src/auth/auth-client'
import { CANCEL_GRACE_MS } from '../../src/auth/native-google'
import { endSession, sessionState, sessionToken } from '../../src/auth/session-store'
import NativeBridge from '../../src/platform/NativeBridge'

const SCHEME = 'garden.pebble.android'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  listeners: new Map<string, (event: unknown) => void>(),
  launchUrl: undefined as string | undefined,
  appId: 'garden.pebble.android',
  open: vi.fn(),
  close: vi.fn(),
  addListener: async (name: string, callback: (event: unknown) => void) => {
    mocks.listeners.set(name, callback)
    return { remove: async () => { if (mocks.listeners.get(name) === callback) mocks.listeners.delete(name) } }
  },
}))
vi.mock('react-router', () => ({ useNavigate: () => mocks.navigate, useLocation: () => ({ pathname: '/login', search: '' }) }))
vi.mock('../../src/platform/native', () => ({ isNative: () => true, apiUrl: (path: string) => `https://pebble.test${path}` }))
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: mocks.addListener,
    getInfo: async () => ({ id: mocks.appId }),
    getLaunchUrl: async () => (mocks.launchUrl ? { url: mocks.launchUrl } : undefined),
    minimizeApp: vi.fn(),
  },
}))
vi.mock('@capacitor/browser', () => ({ Browser: { open: mocks.open, close: mocks.close, addListener: mocks.addListener } }))

// The API: the exchange answers with `exchange`, and the session is whoever it signed in.
let exchange: () => Response
let signedIn: string | null
const fetchMock = vi.fn(async (url: string, request: RequestInit) => {
  if (url === 'https://pebble.test/api/auth/native/google/exchange') return exchange()
  if (url === 'https://pebble.test/api/auth/get-session') {
    const user = signedIn && request.headers && (request.headers as Record<string, string>).Authorization === `Bearer ${signedIn}`
    return Response.json(user ? { session: { id: 's' }, user: { id: 'ada', email: 'ada@example.test' } } : null)
  }
  throw new TypeError('Failed to fetch')
})
const trades = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/exchange')).map(([, request]) => JSON.parse(String(request.body)) as unknown)

const sha256 = async (text: string) =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Presses "Continue with Google" and returns the address the Custom Tab opened. */
async function openGoogle(returnTo = '/events') {
  await auth.signInWithGoogle(returnTo)
  return new URL((mocks.open.mock.lastCall![0] as { url: string }).url)
}

/** Android opens the app with `url`, as the browser does at the end of the sign-in. */
async function openApp(url: string) {
  await act(async () => { mocks.listeners.get('appUrlOpen')!({ url }) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mocks.listeners.clear()
  mocks.launchUrl = undefined
  mocks.appId = SCHEME
  mocks.open.mockResolvedValue(undefined)
  mocks.close.mockResolvedValue(undefined)
  signedIn = null
  exchange = () => {
    signedIn = 'issued-token'
    return Response.json({ user: { id: 'ada', email: 'ada@example.test' } }, { headers: { 'set-auth-token': 'issued-token' } })
  }
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); endSession(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('offers Google in the native app when the API has it', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ google: true })))
  await expect(auth.googleAvailable()).resolves.toBe(true)
})

it('opens the sign-in in a Custom Tab with its own scheme and the challenge of a verifier it keeps', async () => {
  const opened = await openGoogle()
  expect(`${opened.origin}${opened.pathname}`).toBe('https://pebble.test/api/auth/native/google')
  expect(opened.searchParams.get('scheme')).toBe(SCHEME)
  const { verifier } = JSON.parse(localStorage.getItem('pebble.google.pending')!) as { verifier: string }
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(opened.searchParams.get('challenge')).toBe(await sha256(verifier))
  expect(fetchMock).not.toHaveBeenCalled()
})

it('trades the returned code with its verifier, keeps the token, and opens the page it started from', async () => {
  render(<NativeBridge />)
  await openGoogle('/events?category=Music')
  const { verifier } = JSON.parse(localStorage.getItem('pebble.google.pending')!) as { verifier: string }
  await openApp(`${SCHEME}://google?code=code-1`)

  expect(trades()).toEqual([{ code: 'code-1', verifier }])
  expect(sessionToken()).toBe('issued-token')
  expect(sessionState().session).toEqual({ user: { id: 'ada', email: 'ada@example.test' } })
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/events?category=Music', { replace: true })
  expect(mocks.close).toHaveBeenCalled()
  expect(localStorage.getItem('pebble.google.pending')).toBeNull()
})

it('finishes a sign-in that comes back after Android stopped the app', async () => {
  await openGoogle('/messages')
  mocks.launchUrl = `${SCHEME}://google?code=code-3`
  render(<NativeBridge />)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(trades()).toHaveLength(1)
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/messages', { replace: true })
})

it.each([
  ['account_not_linked'],
  ['USER_BANNED'],
  ['access_denied'],
])('ends a sign-in the API refused (%s) on sign-in with the reason', async error => {
  render(<NativeBridge />)
  await openGoogle()
  await openApp(`${SCHEME}://google?error=${error}`)
  expect(trades()).toEqual([])
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(`/login?error=${error}`, { replace: true })
  expect(sessionToken()).toBeNull()
})

it('ends on sign-in when the code was already used or has expired', async () => {
  exchange = () => Response.json({ code: 'INVALID_CODE', message: 'This sign-in has already finished or has expired.' }, { status: 400 })
  render(<NativeBridge />)
  await openGoogle()
  await openApp(`${SCHEME}://google?code=spent`)
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/login?error=INVALID_CODE', { replace: true })
  expect(sessionState().session).toBeNull()
})

it('reads each return once, and cannot trade a code without the verifier of a sign-in it started', async () => {
  render(<NativeBridge />)
  await openGoogle()
  await openApp(`${SCHEME}://google?code=first`)
  await openApp(`${SCHEME}://google?code=first`)
  expect(trades()).toHaveLength(1)

  mocks.navigate.mockClear()
  await openApp(`${SCHEME}://google?code=unasked`)
  expect(trades()).toHaveLength(1)
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/login?error=INVALID_CODE', { replace: true })
})

it('ignores addresses meant for the other build and anything that is not a Google return', async () => {
  render(<NativeBridge />)
  await openGoogle()
  for (const url of [`${SCHEME}.dev://google?code=x`, `${SCHEME}://other?code=x`, 'https://pebble.test/google?code=x', 'not a url']) await openApp(url)
  expect(trades()).toEqual([])
  expect(mocks.navigate).not.toHaveBeenCalled()
  expect(localStorage.getItem('pebble.google.pending')).not.toBeNull()
})

it('says the sign-in was cancelled when the browser closes without an answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  render(<NativeBridge />)
  await openGoogle()
  await act(async () => { mocks.listeners.get('browserFinished')!({}) })
  await act(async () => { vi.advanceTimersByTime(CANCEL_GRACE_MS) })
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/login?error=google_cancelled', { replace: true })
})

it('does not call it cancelled when the answer arrives as the browser closes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  render(<NativeBridge />)
  await openGoogle()
  await act(async () => { mocks.listeners.get('browserFinished')!({}) })
  await act(async () => { mocks.listeners.get('appUrlOpen')!({ url: `${SCHEME}://google?code=code-4` }) })
  await act(async () => { await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS) })
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/events', { replace: true })
})

it('does not react to the browser closing when no sign-in waits', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  render(<NativeBridge />)
  await act(async () => { mocks.listeners.get('browserFinished')!({}) })
  await act(async () => { vi.advanceTimersByTime(CANCEL_GRACE_MS) })
  expect(mocks.navigate).not.toHaveBeenCalled()
})
