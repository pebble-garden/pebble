import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Mobile from '../../src/mobile/App'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { rememberSessionToken, sessionState, sessionToken, setSession } from '../../src/auth/session-store'
import { disablePush } from '../../src/platform/push'

const mocks = vi.hoisted(() => ({ request: vi.fn(), unregister: vi.fn(), signOut: vi.fn(), native: true }))
const user = { id: 'fixture-user', email: 'fixture@example.test' }
// `request` sees the push cleanup alone: the two session calls are answered apart from it.
vi.mock('../../src/auth/authorizedRequest', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/auth/authorizedRequest')>(),
  authorizedRequest: async (url: string, ...rest: unknown[]) => {
    if (url === '/api/auth/get-session') return sessionState().session && { user }
    return (url === '/api/auth/sign-out' ? mocks.signOut : mocks.request)(url, ...rest) as unknown
  },
}))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: { unregister: mocks.unregister } }))
vi.mock('../../src/platform/native', () => ({ isNative: () => mocks.native }))
vi.mock('../../src/platform/NativeBridge', () => ({ default: () => null }))
vi.mock('../../src/platform/PushBridge', () => ({ default: () => null }))
vi.mock('../../src/supabase', () => ({ supabase: null }))
vi.mock('../../src/ui/Auth', () => ({ Auth: () => <h1>Login</h1>, ConfirmEmail: () => null, ConfirmEmailChange: () => null, ResetPassword: () => null }))

function Location() { return <output aria-label="Current URL">{useLocation().pathname}</output> }
function openLogout() {
  render(<MemoryRouter initialEntries={['/logout']}><Mobile /><Location /></MemoryRouter>)
}
async function tapSignOut() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sign out', exact: true })) })
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('DEV', false)
  vi.stubEnv('VITE_DEV_TOOLS', 'false')
  mocks.native = true
  mocks.request.mockReset().mockResolvedValue(null)
  mocks.unregister.mockReset().mockResolvedValue(undefined)
  mocks.signOut.mockReset().mockResolvedValue({ success: true })
  localStorage.clear()
  localStorage.setItem('pebble.push.token', 'fixture-device-token')
  localStorage.setItem('pebble.push.enabled.fixture-user', '1')
  rememberSessionToken('fixture-session-token')
  setSession({ user, access_token: user.id })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); setSession(null); localStorage.clear() })

it('active mobile logout cleans up server and native push before the session ends, retaining account opt-in', async () => {
  const deletion = deferred(), native = deferred()
  mocks.request.mockReturnValue(deletion.promise)
  mocks.unregister.mockReturnValue(native.promise)
  openLogout()
  await tapSignOut()
  expect(mocks.request).toHaveBeenCalledWith('/api/push/devices', expect.anything(), expect.objectContaining({
    method: 'DELETE', body: { token: 'fixture-device-token' }, signal: expect.any(AbortSignal),
  }))
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(mocks.signOut).not.toHaveBeenCalled()
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
  await act(async () => { deletion.resolve() })
  expect(mocks.signOut).not.toHaveBeenCalled()
  expect(sessionState().session).not.toBeNull()
  await act(async () => { native.resolve() })
  expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith('/api/auth/sign-out', expect.anything(), { body: {} })
  expect(sessionState().session).toBeNull()
  expect(sessionToken()).toBeNull()
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
  expect(localStorage.getItem('pebble.push.enabled.fixture-user')).toBe('1')
  const signal = mocks.request.mock.calls[0][2].signal as AbortSignal
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(signal.aborted).toBe(false) // Successful cleanup clears its timeout (query-cache timers are unrelated).
})

it('deregistration failures do not block logout or retry or expose a token', async () => {
  mocks.request.mockRejectedValue(new Error('fixture-device-token'))
  mocks.unregister.mockRejectedValue(new Error('native unavailable'))
  openLogout()
  await tapSignOut()
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
  expect(document.body.textContent).not.toContain('fixture-device-token')
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(mocks.request).toHaveBeenCalledTimes(1)
})

it.each(['server', 'native', 'both'])('stalled %s cleanup is aborted at three seconds and does not block sign-out or retry', async stalledPart => {
  const stalled = deferred()
  if (stalledPart !== 'native') mocks.request.mockReturnValue(stalled.promise)
  if (stalledPart !== 'server') mocks.unregister.mockReturnValue(stalled.promise)
  openLogout()
  await tapSignOut()
  expect(mocks.signOut).not.toHaveBeenCalled()
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(2999) })
  expect(mocks.signOut).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
  expect(mocks.request.mock.calls[0][2].signal.aborted).toBe(true)
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
  await act(async () => { stalled.resolve(); await vi.advanceTimersByTimeAsync(10000) })
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
})

it('duplicate taps share one cleanup and one sign-out', async () => {
  const deletion = deferred()
  mocks.request.mockReturnValue(deletion.promise)
  openLogout()
  const button = screen.getByRole('button', { name: 'Sign out', exact: true })
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(mocks.signOut).not.toHaveBeenCalled()
  await act(async () => { deletion.resolve() })
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
})

it('a browser whose sign-out the API did not confirm stays signed in, shows the error and permits a retry', async () => {
  mocks.native = false
  mocks.signOut.mockRejectedValueOnce(new ApiRequestError('Something went wrong.', 500, 'internal_error'))
  openLogout()
  await tapSignOut()
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(mocks.unregister).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Current URL').textContent).toBe('/logout')
  expect(screen.getByText('Could not sign out. Try again.')).toBeTruthy()
  expect(sessionState().session).not.toBeNull()
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
  await tapSignOut()
  expect(mocks.signOut).toHaveBeenCalledTimes(2)
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(sessionState().session).toBeNull()
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
})

it('the native app forgets its session even when the API cannot be reached', async () => {
  mocks.signOut.mockRejectedValue(new ApiRequestError('This service is unavailable. Try again.', 0, 'network'))
  openLogout()
  await tapSignOut()
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
  expect(sessionState().session).toBeNull()
  expect(sessionToken()).toBeNull()
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
})

it('logout still unregisters native push without a remembered token and retains opt-in', async () => {
  localStorage.removeItem('pebble.push.token')
  openLogout()
  await tapSignOut()
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(mocks.signOut).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('pebble.push.enabled.fixture-user')).toBe('1')
})

it('disabling push uses native and server cleanup but clears account opt-in, unlike logout', async () => {
  await disablePush('fixture-user')
  expect(mocks.request).toHaveBeenCalledTimes(1)
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('pebble.push.token')).toBeNull()
  expect(localStorage.getItem('pebble.push.enabled.fixture-user')).toBeNull()
  expect(mocks.signOut).not.toHaveBeenCalled()
})

it('disabling push still unregisters native push if server deletion fails', async () => {
  mocks.request.mockRejectedValue(new Error('unavailable'))
  await expect(disablePush('fixture-user')).rejects.toThrow('unavailable')
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('pebble.push.enabled.fixture-user')).toBeNull()
})
