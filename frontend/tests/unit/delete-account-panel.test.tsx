import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { rememberSessionToken, sessionState, sessionToken, setSession } from '../../src/auth/session-store'
import { DeleteAccountPanel } from '../../src/features/account/DeleteAccountPanel'

const mocks = vi.hoisted(() => ({ remove: vi.fn() }))
vi.mock('../../src/features/account/account-deletion-client', () => ({ deleteMyAccount: mocks.remove }))

beforeEach(() => {
  mocks.remove.mockReset().mockResolvedValue(undefined)
  rememberSessionToken('fixture-session-token')
  setSession({ user: { id: 'fixture-user', email: 'fixture@example.test' }, access_token: 'fixture-user' })
})
afterEach(() => { cleanup(); setSession(null); localStorage.clear() })

function panel() {
  const close = vi.fn()
  render(<MemoryRouter initialEntries={['/settings']}><Routes>
    <Route path="/settings" element={<DeleteAccountPanel close={close}/>}/>
    <Route path="/welcome" element={<h1>Signed out</h1>}/>
  </Routes></MemoryRouter>)
  return close
}

it('uses shared non-submit actions and requires the confirmation word before deletion', () => {
  const close = panel()
  const remove = screen.getByRole('button', { name: 'Delete my account', exact: true }) as HTMLButtonElement
  expect(remove.type).toBe('button')
  expect(remove.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delete' } })
  expect(remove.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
  expect(remove.disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Keep my account' }))
  expect(close).toHaveBeenCalledOnce()
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(sessionState().session).not.toBeNull()
})

it('deletes only after confirmation, then forgets the session on this device and navigates away', async () => {
  panel()
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
  fireEvent.click(screen.getByRole('button', { name: 'Delete my account', exact: true }))
  await screen.findByRole('heading', { name: 'Signed out' })
  expect(mocks.remove).toHaveBeenCalledOnce()
  expect(sessionState().session).toBeNull()
  expect(sessionToken()).toBeNull()
})

it('retains confirmation and session if deletion fails', async () => {
  mocks.remove.mockRejectedValue(new Error('Deletion could not be confirmed.'))
  panel()
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } })
  fireEvent.click(screen.getByRole('button', { name: 'Delete my account', exact: true }))
  expect((await screen.findByRole('alert')).textContent).toBe('Deletion could not be confirmed.')
  await waitFor(() => expect((screen.getByRole('button', { name: 'Delete my account', exact: true }) as HTMLButtonElement).disabled).toBe(false))
  expect((screen.getByLabelText('Type DELETE to confirm') as HTMLInputElement).value).toBe('DELETE')
  expect(sessionState().session).not.toBeNull()
  expect(sessionToken()).toBe('fixture-session-token')
})
