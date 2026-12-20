import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { Auth } from '../../src/auth/Auth'

const auth = vi.hoisted(() => ({ signIn: vi.fn(), googleAvailable: vi.fn(), signInWithGoogle: vi.fn(), resendConfirmation: vi.fn() }))
vi.mock('../../src/auth/auth-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/auth/auth-client')>(), ...auth }))

function Location() {
  const { pathname, search } = useLocation()
  return <span data-testid="url">{pathname}{search}</span>
}
function open(url: string) {
  render(<MemoryRouter initialEntries={[url]}><Auth /><Location /></MemoryRouter>)
}
function enter(email: string, password: string) {
  fireEvent.change(screen.getByRole('textbox', { name: /email/i }), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
}
const url = () => screen.getByTestId('url').textContent

beforeEach(() => {
  auth.signIn.mockReset().mockResolvedValue(undefined)
  auth.googleAvailable.mockReset().mockResolvedValue(false)
  auth.signInWithGoogle.mockReset().mockResolvedValue(undefined)
  auth.resendConfirmation.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

it('signs in with one submission and opens the page the visitor came for', async () => {
  open('/login?returnTo=%2Fevents%3Fcategory%3DMusic')
  enter('qa@example.test', 'Synthetic-password-1!')
  await waitFor(() => expect(url()).toBe('/events?category=Music'))
  expect(auth.signIn).toHaveBeenCalledExactlyOnceWith('qa@example.test', 'Synthetic-password-1!')
})

it('says why sign-in failed and allows another try', async () => {
  auth.signIn.mockRejectedValueOnce(new ApiRequestError('Could not sign in. Check your email and password.', 401, 'INVALID_EMAIL_OR_PASSWORD'))
  open('/login')
  enter('qa@example.test', 'Synthetic-password-1!')
  expect((await screen.findByRole('alert')).textContent).toBe('Could not sign in. Check your email and password.')
  expect(screen.queryByRole('button', { name: 'Send the link again' })).toBeNull()
  expect(url()).toBe('/login')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
  await waitFor(() => expect(url()).toBe('/'))
  expect(auth.signIn).toHaveBeenCalledTimes(2)
})

it('offers a new confirmation link to an address that has not confirmed', async () => {
  auth.signIn.mockRejectedValue(new ApiRequestError('Confirm your email before signing in. The link is in your inbox.', 403, 'EMAIL_NOT_VERIFIED'))
  open('/login')
  enter('new@example.test', 'Synthetic-password-1!')
  expect((await screen.findByRole('alert')).textContent).toMatch(/Confirm your email before signing in/)
  fireEvent.click(screen.getByRole('button', { name: 'Send the link again' }))
  expect((await screen.findByRole('status')).textContent).toMatch(/a new link is on its way/)
  expect(auth.resendConfirmation).toHaveBeenCalledExactlyOnceWith('new@example.test')
  expect(screen.queryByRole('button', { name: 'Send the link again' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says how long to wait when attempts are limited', async () => {
  auth.signIn.mockRejectedValue(new ApiRequestError('Too many attempts. Try again in 4 minutes.', 429, 'RATE_LIMITED', undefined, 240))
  open('/login')
  enter('qa@example.test', 'Synthetic-password-1!')
  expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 4 minutes.')
})

it('offers Google only when the API does, and returns to the page the visitor came for', async () => {
  open('/login?returnTo=%2Fevents')
  await waitFor(() => expect(auth.googleAvailable).toHaveBeenCalled())
  expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull()
  cleanup()
  auth.googleAvailable.mockResolvedValue(true)
  open('/login?returnTo=%2Fevents')
  fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }))
  await waitFor(() => expect(auth.signInWithGoogle).toHaveBeenCalledExactlyOnceWith('/events'))
})

it.each([
  ['account_not_linked', /Google could not be connected to your Pebble account/],
  ['USER_BANNED', /This account is suspended/],
  ['state_mismatch', /Google sign-in did not finish/],
  ['google_cancelled', /Google sign-in was cancelled/],
  ['INVALID_CODE', /This Google sign-in has already finished or has expired/],
])('explains a Google sign-in that came back with %s, then drops the code from the address', async (code, message) => {
  open(`/login?error=${code}&returnTo=%2Fevents`)
  expect(screen.getByRole('alert').textContent).toMatch(message)
  await waitFor(() => expect(url()).toBe('/login?returnTo=%2Fevents'))
  enter('qa@example.test', 'Synthetic-password-1!')
  await waitFor(() => expect(url()).toBe('/events'))
})

it('explains each Google sign-in the native app returns to the open screen', async () => {
  // The native app sends the open sign-in screen to /login?error=<code> when Google comes back.
  function Return({ code }: { code: string }) {
    const navigate = useNavigate()
    return <button onClick={() => void navigate(`/login?error=${code}`, { replace: true })}>{code}</button>
  }
  render(<MemoryRouter initialEntries={['/login']}><Auth /><Return code="google_cancelled" /><Return code="INVALID_CODE" /><Location /></MemoryRouter>)
  expect(screen.queryByRole('alert')).toBeNull()
  for (const [code, message] of [['google_cancelled', /cancelled/], ['INVALID_CODE', /already finished/], ['google_cancelled', /cancelled/]] as const) {
    fireEvent.click(screen.getByRole('button', { name: code }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(message))
    await waitFor(() => expect(url()).toBe('/login'))
  }
})
