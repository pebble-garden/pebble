import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { ProfileSettings } from '../../src/features/account/Settings'

const auth = vi.hoisted(() => ({ signInMethods: vi.fn(), changeEmail: vi.fn(), changePassword: vi.fn() }))
vi.mock('../../src/auth/auth-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/auth/auth-client')>(), ...auth }))
vi.mock('../../src/auth/current', () => ({ useCurrent: () => ({ account: null, busy: false, session: { user: { id: 'owner', email: 'owner@example.test' } } }) }))

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  auth.signInMethods.mockReset().mockResolvedValue(['credential'])
  auth.changeEmail.mockReset().mockResolvedValue(undefined)
  auth.changePassword.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

function open() {
  render(<MemoryRouter initialEntries={['/profile?section=account']}><ProfileSettings section="account" /></MemoryRouter>)
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
function type(label: string, value: string) { fireEvent.change(field(label), { target: { value } }) }
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }))

it('names the ways the account signs in', async () => {
  auth.signInMethods.mockResolvedValue(['credential', 'google'])
  open()
  expect(screen.getByText('Loading…')).toBeTruthy()
  expect(await screen.findByText('password, google')).toBeTruthy()
  expect(screen.getByText('owner@example.test')).toBeTruthy()
})

it('says so when the sign-in methods cannot be loaded, and still offers the password form', async () => {
  auth.signInMethods.mockRejectedValue(new ApiRequestError('Sign-in methods could not be loaded.', 0, 'network'))
  open()
  expect(await screen.findByText('Provider information unavailable')).toBeTruthy()
  expect(field('Current password')).toBeTruthy()
})

it('starts an email change that the current address approves first', async () => {
  open()
  type('New email', ' Owner@Example.test ')
  press('Change email')
  expect((await screen.findByRole('alert')).textContent).toBe('That is already your email.')
  expect(auth.changeEmail).not.toHaveBeenCalled()
  type('New email', ' new@example.test ')
  press('Change email')
  expect((await screen.findByRole('status')).textContent).toBe('Check your current inbox to approve the change. We then send a link to the new address.')
  expect(auth.changeEmail).toHaveBeenCalledExactlyOnceWith('new@example.test')
  expect(field('New email').value).toBe('')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says why an email change could not start', async () => {
  auth.changeEmail.mockRejectedValue(new ApiRequestError('Too many attempts. Try again in 9 minutes.', 429, 'RATE_LIMITED', undefined, 540))
  open()
  type('New email', 'new@example.test')
  press('Change email')
  expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 9 minutes.')
  expect(field('New email').value).toBe('new@example.test')
  expect(screen.queryByRole('status')).toBeNull()
})

it('changes the password only with the current one', async () => {
  open()
  type('Current password', 'The-old-password-1')
  type('New password', 'A-brand-new-password-1')
  type('Confirm password', 'A-different-password-1')
  press('Update password')
  expect((await screen.findByRole('alert')).textContent).toBe('Use 8–128 characters and make sure both passwords match.')
  expect(auth.changePassword).not.toHaveBeenCalled()

  auth.changePassword.mockRejectedValueOnce(new ApiRequestError('Your current password is not correct.', 400, 'INVALID_PASSWORD'))
  type('Confirm password', 'A-brand-new-password-1')
  press('Update password')
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Your current password is not correct.'))
  expect(field('New password').value).toBe('A-brand-new-password-1')

  press('Update password')
  expect((await screen.findByRole('status')).textContent).toBe('Password updated. Your other devices are signed out.')
  expect(auth.changePassword.mock.calls).toEqual([['The-old-password-1', 'A-brand-new-password-1'], ['The-old-password-1', 'A-brand-new-password-1']])
  for (const label of ['Current password', 'New password', 'Confirm password']) expect(field(label).value).toBe('')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('sends an account that only signs in with Google to the reset link', async () => {
  auth.signInMethods.mockResolvedValue(['google'])
  open()
  const link = await screen.findByRole('link', { name: 'send yourself a reset link', hidden: true })
  expect(link.getAttribute('href')).toBe('/auth/forgot-password?email=owner%40example.test')
  expect(screen.queryByLabelText('Current password')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Update password', hidden: true })).toBeNull()
  expect(screen.getByText('google')).toBeTruthy()
})

it('opens the account deletion confirmation from Account & security', async () => {
  open()
  fireEvent.click(screen.getByRole('button', { name: /^Delete account/ }))
  expect(await screen.findByRole('dialog', { name: 'Delete account' })).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement).disabled).toBe(true)
  press('Keep my account')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete account' })).toBeNull())
})
