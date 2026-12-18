import { act, cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { rememberSessionToken, setSession, type Session } from '../../src/auth/session-store'
import PushBridge from '../../src/platform/PushBridge'
import { refreshPushToken, setPushEnabled } from '../../src/platform/push'

const mocks = vi.hoisted(() => ({ nativeFetch: vi.fn(), addListener: vi.fn(), register: vi.fn(), unregister: vi.fn(), remove: vi.fn() }))
// The hook without its own request to the API: the store alone says who is signed in.
vi.mock('../../src/auth/useSession', async () => {
  const { useSyncExternalStore } = await import('react')
  const { sessionState, subscribeSession } = await import('../../src/auth/session-store')
  return { useSession: () => useSyncExternalStore(subscribeSession, sessionState) }
})
vi.mock('../../src/platform/native', () => ({ isNative: () => true, apiUrl: (path: string) => `https://api.fixture.invalid${path}` }))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {
  addListener: mocks.addListener, register: mocks.register, unregister: mocks.unregister,
  checkPermissions: async () => ({ receive: 'granted' }),
} }))

const callbacks = new Map<string, (value: never) => void>()
const account = (id: string): Session => ({ user: { id, email: `${id}@example.test` }, access_token: id })
const deliverToken = () => callbacks.get('registration')?.({ value: 'fixture-account-a-token' } as never)
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve() }
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  callbacks.clear()
  rememberSessionToken('fixture-session-token')
  setSession(account('account-a'))
  mocks.remove.mockReset().mockResolvedValue(undefined)
  mocks.unregister.mockReset().mockResolvedValue(undefined)
  mocks.addListener.mockReset().mockImplementation(async (kind, callback) => { callbacks.set(kind, callback); return { remove: mocks.remove } })
  mocks.register.mockReset().mockImplementation(async () => { deliverToken() })
  mocks.nativeFetch.mockReset().mockImplementation(async () => new Response('null', { headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', mocks.nativeFetch)
})
afterEach(() => {
  cleanup()
  setPushEnabled('account-a', false)
  setPushEnabled('account-b', false)
  setSession(null)
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('the bridge cannot send a token that arrives after another account has signed in', async () => {
  mocks.register.mockResolvedValue(undefined)
  setPushEnabled('account-a', true)
  render(<MemoryRouter><PushBridge /></MemoryRouter>)
  await act(flush)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(mocks.nativeFetch).not.toHaveBeenCalled()
  await act(async () => { setSession(account('account-b')); await flush() })
  await act(async () => { deliverToken(); await flush() })
  expect(mocks.nativeFetch).not.toHaveBeenCalled()
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
})

it('a push POST for one account is refused once another is signed in, even before the bridge reacts', async () => {
  mocks.register.mockResolvedValue(undefined)
  setPushEnabled('account-a', true)
  const pending = refreshPushToken('account-a').catch(() => undefined)
  await flush()
  expect(mocks.register).toHaveBeenCalledTimes(1)
  setSession(account('account-b'))
  deliverToken()
  await pending
  expect(mocks.nativeFetch).not.toHaveBeenCalled()
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
})

it('push refresh dispatches once for the expected account, under the device’s session token', async () => {
  setPushEnabled('account-a', true)
  await refreshPushToken('account-a')
  expect(mocks.nativeFetch).toHaveBeenCalledExactlyOnceWith('https://api.fixture.invalid/api/push/devices', expect.objectContaining({
    method: 'POST', credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer fixture-session-token' }),
  }))
  expect(localStorage.getItem('pebble.push.token')).toBe('fixture-account-a-token')
})

it('cancellation after dispatch cannot roll the request back, but prevents stale local token storage', async () => {
  // The stand-in ignores the signal: a request that has left the device cannot be recalled.
  let release!: (response: Response) => void
  mocks.nativeFetch.mockReturnValue(new Promise<Response>(resolve => { release = resolve }))
  setPushEnabled('account-a', true)
  const controller = new AbortController()
  const pending = refreshPushToken('account-a', controller.signal).catch(() => undefined)
  await flush()
  expect(mocks.nativeFetch).toHaveBeenCalledTimes(1)
  controller.abort()
  await pending
  release(new Response('null', { headers: { 'Content-Type': 'application/json' } }))
  await flush()
  expect(mocks.nativeFetch).toHaveBeenCalledTimes(1) // Accepted work was not undone or retried.
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
})
