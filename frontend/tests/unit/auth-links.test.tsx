import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { ConfirmEmail, ConfirmEmailChange, ResetPassword } from '../../src/auth/Auth'

const auth = vi.hoisted(() => ({ followEmailLink: vi.fn(), resetPassword: vi.fn(), resendConfirmation: vi.fn() }))
vi.mock('../../src/auth/auth-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/auth/auth-client')>(), ...auth }))

function Location() {
  const { pathname, search } = useLocation()
  return <span data-testid="url">{pathname}{search}</span>
}
function open(url: string) {
  render(<MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/auth/confirm" element={<ConfirmEmail />} />
      <Route path="/auth/reset" element={<ResetPassword />} />
      <Route path="/auth/email-change" element={<ConfirmEmailChange />} />
      <Route path="*" element={<h1>Elsewhere</h1>} />
    </Routes>
    <Location />
  </MemoryRouter>)
}
const url = () => screen.getByTestId('url').textContent
const used = () => new ApiRequestError('This link was already used or has expired.', 401, 'INVALID_TOKEN')

beforeEach(() => {
  auth.followEmailLink.mockReset().mockResolvedValue(true)
  auth.resetPassword.mockReset().mockResolvedValue(undefined)
  auth.resendConfirmation.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

it('confirms an account only when the button is pressed, with the token gone from the address', async () => {
  open('/auth/confirm?token=confirm-token')
  expect(screen.getByRole('heading', { name: 'Confirm your email' })).toBeTruthy()
  await waitFor(() => expect(url()).toBe('/auth/confirm'))
  // A mail scanner that opens the link gets this far and no further.
  expect(auth.followEmailLink).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }))
  await waitFor(() => expect(url()).toBe('/'))
  expect(auth.followEmailLink).toHaveBeenCalledExactlyOnceWith('confirm-token')
})

it('asks for a sign-in when the confirmation link was used before', async () => {
  auth.followEmailLink.mockResolvedValue(false)
  open('/auth/confirm?token=confirm-token')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }))
  expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login')
  expect(url()).toBe('/auth/confirm')
})

it('offers a new confirmation link when this one has expired or carries no token', async () => {
  auth.followEmailLink.mockRejectedValue(new ApiRequestError('This link was already used or has expired.', 401, 'TOKEN_EXPIRED'))
  open('/auth/confirm?token=old-token')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }))
  expect(await screen.findByRole('heading', { name: 'Link expired' })).toBeTruthy()
  expect(screen.getByText('This link was already used or has expired.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText(/new confirmation link/i), { target: { value: 'x@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Resend confirmation' }))
  expect((await screen.findByRole('status')).textContent).toMatch(/a new link is on its way/)
  expect(auth.resendConfirmation).toHaveBeenCalledExactlyOnceWith('x@example.test')
  cleanup()
  open('/auth/confirm')
  expect(screen.getByRole('heading', { name: 'Link expired' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login')
})

it('keeps the button when a link could not be followed for another reason', async () => {
  auth.followEmailLink.mockRejectedValueOnce(new ApiRequestError('Could not reach Pebble. Check your connection and try again.', 0, 'network'))
  open('/auth/confirm?token=confirm-token')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Could not reach Pebble. Check your connection and try again.')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }))
  await waitFor(() => expect(url()).toBe('/'))
  expect(auth.followEmailLink.mock.calls).toEqual([['confirm-token'], ['confirm-token']])
})

function typeNewPassword(password: string, confirmation = password) {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirmation } })
  fireEvent.click(screen.getByRole('button', { name: 'Update password' }))
}

it('sets a new password from a reset link and then asks for a sign-in', async () => {
  open('/auth/reset?token=reset-token')
  expect(screen.getByRole('heading', { name: 'Set a new password' })).toBeTruthy()
  await waitFor(() => expect(url()).toBe('/auth/reset'))
  typeNewPassword('A-brand-new-password-1', 'A-different-password-1')
  expect((await screen.findByRole('alert')).textContent).toBe('Use 8–128 characters and make sure the passwords match.')
  expect(auth.resetPassword).not.toHaveBeenCalled()
  typeNewPassword('A-brand-new-password-1')
  expect(await screen.findByRole('heading', { name: 'Password updated' })).toBeTruthy()
  expect(auth.resetPassword).toHaveBeenCalledExactlyOnceWith('reset-token', 'A-brand-new-password-1')
  expect(screen.getByRole('status').textContent).toBe('Your password is updated. Sign in with the new one.')
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login')
  expect(screen.queryByLabelText('Password')).toBeNull()
})

it('offers a new reset link when this one was used, has expired or carries no token', async () => {
  auth.resetPassword.mockRejectedValue(new ApiRequestError('This link was already used or has expired.', 400, 'INVALID_TOKEN'))
  open('/auth/reset?token=used-token')
  typeNewPassword('A-brand-new-password-1')
  expect(await screen.findByRole('heading', { name: 'Link expired' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Send a new reset link' }).getAttribute('href')).toBe('/auth/forgot-password')
  cleanup()
  open('/auth/reset')
  expect(screen.getByRole('heading', { name: 'Link expired' })).toBeTruthy()
  expect(screen.queryByLabelText('Password')).toBeNull()
})

it('keeps the reset form when the password is refused for another reason', async () => {
  auth.resetPassword.mockRejectedValue(new ApiRequestError('Too many attempts. Try again in 3 minutes.', 429, 'RATE_LIMITED', undefined, 180))
  open('/auth/reset?token=reset-token')
  typeNewPassword('A-brand-new-password-1')
  expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 3 minutes.')
  expect(screen.getByRole('button', { name: 'Update password' })).toBeTruthy()
})

it.each([
  ['current', /Approve the change from your current address/, 'Check your new inbox', /We sent a link to your new address/],
  ['new', /Confirm that this address is yours/, 'Email changed', /This is now your Pebble email/],
])('follows the %s step of an email change only when the button is pressed', async (step, question, title, outcome) => {
  open(`/auth/email-change?token=change-token&step=${step}`)
  expect(screen.getByRole('heading', { name: 'Confirm your email change' })).toBeTruthy()
  expect(screen.getByText(question)).toBeTruthy()
  await waitFor(() => expect(url()).toBe(`/auth/email-change?step=${step}`))
  expect(auth.followEmailLink).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email change' }))
  expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toMatch(outcome)
  expect(auth.followEmailLink).toHaveBeenCalledExactlyOnceWith('change-token')
  expect(screen.getByRole('link', { name: 'Back to Pebble' }).getAttribute('href')).toBe('/')
})

it.each(['/auth/email-change?token=change-token', '/auth/email-change?token=change-token&step=other', '/auth/email-change?step=new'])('sends %s back to Settings', url => {
  open(url)
  expect(screen.getByRole('heading', { name: 'Link expired' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Start again in Settings' }).getAttribute('href')).toBe('/profile?section=account')
  expect(screen.queryByRole('button', { name: 'Confirm email change' })).toBeNull()
})

it('explains an email-change link that was used, and one opened under another account', async () => {
  auth.followEmailLink.mockRejectedValueOnce(new ApiRequestError('This link belongs to another account. Sign out, then open it again.', 401, 'INVALID_USER'))
    .mockRejectedValueOnce(used())
  open('/auth/email-change?token=change-token&step=new')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email change' }))
  expect((await screen.findByRole('alert')).textContent).toBe('This link belongs to another account. Sign out, then open it again.')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email change' }))
  expect(await screen.findByRole('heading', { name: 'Link expired' })).toBeTruthy()
})
