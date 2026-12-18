import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { authorizedRequest } from '../../src/auth/authorizedRequest'
import { endSession, sessionState } from '../../src/auth/session-store'
import { useSession } from '../../src/auth/useSession'

// What GET /api/auth/get-session answers: Better Auth's session and user, or null.
const answer = (id: string | null) => Response.json(id && { session: { id: `session-of-${id}`, token: 'never-kept' }, user: { id, email: `${id}@example.test`, emailVerified: true } })
const server = vi.hoisted(() => ({ user: null as string | null }))
const fetchMock = vi.fn()

function Account({ label }: { label: string }) {
  const { session, ready } = useSession()
  return <p>{label}: {ready ? session?.user.id ?? 'guest' : 'loading'}</p>
}
const checks = () => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/get-session').length

beforeEach(() => {
  server.user = 'account-a'
  fetchMock.mockReset().mockImplementation(async (url: string) => url === '/api/auth/get-session'
    ? answer(server.user)
    : Response.json({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } }, { status: 401 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('says nothing until the API has answered, then gives every reader the same account', async () => {
  render(<><Account label="Shell" /><Account label="Events" /></>)
  expect(screen.getByText('Shell: loading')).toBeTruthy()
  await screen.findByText('Shell: account-a')
  expect(screen.getByText('Events: account-a')).toBeTruthy()
  expect(checks()).toBe(1)
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/get-session', expect.objectContaining({ method: 'GET', credentials: 'same-origin', headers: {} }))
  // Only what the app reads is kept: the user's id and email, never Better Auth's session token.
  expect(sessionState().session).toEqual({ user: { id: 'account-a', email: 'account-a@example.test' }, access_token: 'account-a' })
})

it('asks again when the app returns to the foreground and when the network returns', async () => {
  render(<Account label="Shell" />)
  await screen.findByText('Shell: account-a')
  const before = checks()
  server.user = 'account-b'
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await screen.findByText('Shell: account-b')
  server.user = null
  act(() => { window.dispatchEvent(new Event('online')) })
  await screen.findByText('Shell: guest')
  expect(checks()).toBe(before + 2)
})

it('follows another tab that signs out, and tells the other tabs when it signs out itself', async () => {
  render(<Account label="Shell" />)
  await screen.findByText('Shell: account-a')
  const told = () => localStorage.getItem('pebble.session.changed')
  const before = told()
  server.user = null
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'pebble.push.token' })) })
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'pebble.session.changed' })) })
  await screen.findByText('Shell: guest')
  // What a tab learned from another tab it does not announce in turn.
  expect(told()).toBe(before)

  server.user = 'account-a'
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await screen.findByText('Shell: account-a')
  const found = told()
  expect(found).not.toBe(before)
  act(() => endSession())
  expect(screen.getByText('Shell: guest')).toBeTruthy()
  expect(told()).not.toBe(found)
})

it('signs every reader out when any request learns that the session is gone', async () => {
  render(<><Account label="Shell" /><Account label="Events" /></>)
  await screen.findByText('Shell: account-a')
  await act(async () => { await authorizedRequest('/api/garden', z.null()).catch(() => undefined) })
  expect(screen.getByText('Shell: guest')).toBeTruthy()
  expect(screen.getByText('Events: guest')).toBeTruthy()
})

it('keeps the account through a failed check, and stops asking once nothing reads it', async () => {
  const view = render(<Account label="Shell" />)
  await screen.findByText('Shell: account-a')
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const before = checks()
  act(() => { window.dispatchEvent(new Event('online')) })
  await waitFor(() => expect(checks()).toBe(before + 1))
  expect(screen.getByText('Shell: account-a')).toBeTruthy()
  view.unmount()
  window.dispatchEvent(new Event('online'))
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new StorageEvent('storage', { key: 'pebble.session.changed' }))
  await Promise.resolve()
  expect(checks()).toBe(before + 1)
})
