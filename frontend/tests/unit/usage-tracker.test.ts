import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSession } from '../../src/auth/session-store'
import { trackProfileOpen, useUsageHeartbeat } from '../../src/features/usage/tracker'

const calls = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 204 }))
const sent = () => calls.mock.calls.map(([url, init]) => `${init?.method} ${String(url)}`)
const signIn = (id: string) => setSession({ user: { id, email: `${id}@example.test` }, access_token: id })
function show(visible: boolean) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden')
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  calls.mockClear()
  vi.stubGlobal('fetch', calls)
  signIn('first')
})
afterEach(() => { cleanup(); setSession(null); Reflect.deleteProperty(navigator, 'webdriver'); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('reports the app as open at once and every 30 seconds, with nothing but the session', async () => {
  renderHook(() => useUsageHeartbeat('first'))
  expect(sent()).toEqual(['POST /api/usage/heartbeat'])
  expect(calls.mock.calls[0]![1]).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: {}, body: undefined })
  await vi.advanceTimersByTimeAsync(29_999)
  expect(sent()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(60_001)
  expect(sent()).toEqual(['POST /api/usage/heartbeat', 'POST /api/usage/heartbeat', 'POST /api/usage/heartbeat', 'POST /api/usage/heartbeat'])
})

it('reports nothing while the page is hidden, and again as soon as it shows', async () => {
  show(false)
  const hook = renderHook(() => useUsageHeartbeat('first'))
  await vi.advanceTimersByTimeAsync(90_000)
  expect(sent()).toEqual([])
  show(true)
  expect(sent()).toHaveLength(1)
  show(false)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(sent()).toHaveLength(1)
  show(true)
  hook.unmount()
  await vi.advanceTimersByTimeAsync(90_000)
  expect(sent()).toHaveLength(2)
})

it('keeps reporting after a beat fails', async () => {
  calls.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  renderHook(() => useUsageHeartbeat('first'))
  await vi.advanceTimersByTimeAsync(30_000)
  expect(sent()).toHaveLength(2)
})

it('reports for the account that is signed in now, never for the one before', async () => {
  const hook = renderHook(({ id }) => useUsageHeartbeat(id), { initialProps: { id: 'first' } })
  expect(sent()).toHaveLength(1)
  // The session has moved on and the screen has not caught up yet: nothing goes out under the other account.
  signIn('second')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(sent()).toHaveLength(1)
  hook.rerender({ id: 'second' })
  expect(sent()).toHaveLength(2)
})

it('counts a profile that was opened, and shrugs off a failure', async () => {
  trackProfileOpen()
  expect(sent()).toEqual(['POST /api/usage/profile-open'])
  calls.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(() => trackProfileOpen()).not.toThrow()
  await vi.advanceTimersByTimeAsync(0)
})

it('reports nothing from an automated browser', async () => {
  Object.defineProperty(navigator, 'webdriver', { configurable: true, value: true })
  renderHook(() => useUsageHeartbeat('first'))
  trackProfileOpen()
  await vi.advanceTimersByTimeAsync(90_000)
  expect(sent()).toEqual([])
})
