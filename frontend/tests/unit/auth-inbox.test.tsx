import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { Auth } from '../../src/auth/Auth'

const auth = vi.hoisted(() => ({ signUp: vi.fn(), resendConfirmation: vi.fn(), requestPasswordReset: vi.fn(), googleAvailable: vi.fn() }))
vi.mock('../../src/auth/auth-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/auth/auth-client')>(), ...auth }))
beforeEach(() => {
  for (const action of Object.values(auth)) action.mockReset().mockResolvedValue(undefined)
  auth.googleAvailable.mockResolvedValue(false)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

async function register(email: string) {
  render(<MemoryRouter initialEntries={['/register']}><Auth mode="register" /></MemoryRouter>)
  fireEvent.change(screen.getByRole('textbox', { name: /email/i }), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Synthetic-password-1!' } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Synthetic-password-1!' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect(await screen.findByRole('heading', { name: 'Check your inbox' })).toBeTruthy()
}
async function waitOutCooldown() {
  for (let second = 0; second < 31; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
}

it('has no dead home link or logo link on the signed-out sign-in screen', async () => {
  render(<MemoryRouter initialEntries={['/login?returnTo=%2Fcommunity']}><Auth /></MemoryRouter>)
  await act(async () => {})
  expect(screen.queryByRole('link', { name: /back to home/i })).toBeNull()
  expect(screen.queryByRole('link', { name: /pebble home/i })).toBeNull()
})

it('creates the account with an empty name and shows a check-your-inbox state with resend cooldown and a way back', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await register('new@example.test')
  expect(auth.signUp).toHaveBeenCalledExactlyOnceWith('new@example.test', 'Synthetic-password-1!')
  expect(screen.getByRole('link', { name: 'Privacy', exact: true }).getAttribute('target')).toBe('_blank')
  expect(screen.getByText('new@example.test')).toBeTruthy()
  expect((screen.getByRole('button', { name: /Resend in/ }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('link', { name: 'reset your password' })).toBeTruthy()
  await waitOutCooldown()
  fireEvent.click(screen.getByRole('button', { name: 'Resend email' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(auth.resendConfirmation).toHaveBeenCalledExactlyOnceWith('new@example.test')
  expect(screen.getByRole('status').textContent).toBe('Sent again. Check your inbox.')
  fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }))
  expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy()
})

it('does not submit passwords that differ or are too short', async () => {
  render(<MemoryRouter initialEntries={['/register']}><Auth mode="register" /></MemoryRouter>)
  fireEvent.change(screen.getByRole('textbox', { name: /email/i }), { target: { value: 'new@example.test' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Synthetic-password-1!' } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Synthetic-password-2!' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Use 8–128 characters and make sure the passwords match.')
  expect(auth.signUp).not.toHaveBeenCalled()
})

it('shows why the account could not be created', async () => {
  auth.signUp.mockRejectedValue(new ApiRequestError('Too many attempts. Try again in 2 minutes.', 429, 'RATE_LIMITED', undefined, 120))
  render(<MemoryRouter initialEntries={['/register?email=new%40example.test']}><Auth mode="register" /></MemoryRouter>)
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Synthetic-password-1!' } })
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Synthetic-password-1!' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 2 minutes.')
  expect(screen.queryByRole('heading', { name: 'Check your inbox' })).toBeNull()
})

it('says why a resend failed, in the words of the limit it hit', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  auth.resendConfirmation.mockRejectedValue(new ApiRequestError('Too many attempts. Try again in 12 minutes.', 429, 'RATE_LIMITED', undefined, 700))
  await register('new@example.test')
  await waitOutCooldown()
  fireEvent.click(screen.getByRole('button', { name: 'Resend email' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole('alert').textContent).toBe('Too many attempts. Try again in 12 minutes.')
  expect(screen.queryByRole('status')).toBeNull()
})

it('uses the recovery resend after requesting a password reset', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  render(<MemoryRouter initialEntries={['/forgot-password']}><Auth mode="forgot" /></MemoryRouter>)
  fireEvent.change(screen.getByRole('textbox', { name: /email/i }), { target: { value: 'a@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send recovery link' }))
  expect(await screen.findByRole('heading', { name: 'Check your inbox' })).toBeTruthy()
  expect(screen.getByText(/If an account exists, we sent a reset link to/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Privacy', exact: true }).getAttribute('target')).toBe('_blank')
  expect(screen.queryByText(/Already have an account/)).toBeNull()
  await waitOutCooldown()
  fireEvent.click(screen.getByRole('button', { name: 'Resend email' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(auth.requestPasswordReset.mock.calls).toEqual([['a@example.test'], ['a@example.test']])
  expect(auth.resendConfirmation).not.toHaveBeenCalled()
})
