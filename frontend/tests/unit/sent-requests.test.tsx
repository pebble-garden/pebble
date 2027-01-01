import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SentRequests } from '../../src/features/connections/SentRequests'

const cancel = vi.hoisted(() => vi.fn())
vi.mock('../../src/features/connections/client', () => ({ connections: { cancel } }))
vi.mock('../../src/features/account/PersonPhoto', async () => ({
  ...(await vi.importActual<object>('../../src/features/account/PersonPhoto')),
  PersonPhoto: ({ name }: { name: string }) => <span>{name} photo</span>,
}))
afterEach(() => { cleanup(); cancel.mockReset() })

const hank = { id: '00000000-0000-4000-8000-000000000001', displayName: 'Hank Rivera', photoId: null }
const sent = [{ person: hank, mode: 'friends' as const, requestedAt: '2026-11-18T00:00:00.000Z' }]

it('lists sent requests and cancels one after confirming', async () => {
  cancel.mockResolvedValue(null)
  const changed = vi.fn()
  render(<SentRequests sent={sent} changed={changed} />)
  expect(screen.getByText('Hank Rivera')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(cancel).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
  expect(screen.queryByText('Hank Rivera')).toBeNull()
  await waitFor(() => expect(cancel).toHaveBeenCalledWith(hank.id))
  await waitFor(() => expect(changed).toHaveBeenCalled())
})

it('restores the row and explains when cancelling fails', async () => {
  cancel.mockRejectedValue(new Error('This request has already been accepted.'))
  render(<SentRequests sent={sent} changed={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t cancel your request to Hank Rivera. This request has already been accepted.')
  expect(screen.getByText('Hank Rivera')).toBeTruthy()
})

it('shows a request sent again to someone whose earlier request was cancelled', async () => {
  cancel.mockResolvedValue(null)
  const view = render(<SentRequests sent={sent} changed={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
  await waitFor(() => expect(cancel).toHaveBeenCalled())
  view.rerender(<SentRequests sent={[{ ...sent[0], requestedAt: '2026-11-19T00:00:00.000Z' }]} changed={() => {}} />)
  expect(screen.getByText('Hank Rivera')).toBeTruthy()
})

it('gives a neutral name to someone whose name the user may not see', () => {
  render(<SentRequests sent={[{ ...sent[0], person: { ...hank, displayName: null } }]} changed={() => {}} />)
  expect(screen.getByRole('group', { name: 'Request to Unavailable account' })).toBeTruthy()
})
