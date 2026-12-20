import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { rememberSessionToken, sessionToken } from '../../src/auth/session-store'
import { useSession } from '../../src/auth/useSession'

const platform = vi.hoisted(() => ({ native: false }))
vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => platform.native }))

function Account() {
  const { session, ready } = useSession()
  return <p>{ready ? session?.user.id ?? 'guest' : 'loading'}</p>
}
afterEach(() => { cleanup(); platform.native = false; localStorage.clear(); vi.unstubAllGlobals() })

it('stays pending when the first check gets no answer and settles on the next one', async () => {
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ session: { id: 's-1' }, user: { id: 'account-a', email: 'a@example.test' } }))
  vi.stubGlobal('fetch', fetchMock)
  render(<Account />)
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(screen.getByText('loading')).toBeTruthy()
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await screen.findByText('account-a')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('drops the session of a suspended account so that the device can sign in again', async () => {
  platform.native = true
  rememberSessionToken('token-of-suspended.signature')
  const fetchMock = vi.fn(async (url: string) => url === '/api/auth/get-session'
    ? Response.json({ code: 'USER_BANNED', message: 'This account is suspended.' }, { status: 403 })
    : Response.json({ success: true }))
  vi.stubGlobal('fetch', fetchMock)
  render(<Account />)
  await screen.findByText('guest')
  expect(fetchMock.mock.calls.map(([url, request]) => [request?.method, url, request?.headers])).toEqual([
    ['GET', '/api/auth/get-session', { Authorization: 'Bearer token-of-suspended.signature' }],
    ['POST', '/api/auth/sign-out', { Authorization: 'Bearer token-of-suspended.signature', 'Content-Type': 'application/json' }],
  ])
  expect(sessionToken()).toBeNull()
})
