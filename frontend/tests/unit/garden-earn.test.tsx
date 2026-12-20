import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GardenRewards } from '../../../shared/garden'
import { EarnPebbles } from '../../src/features/garden/EarnPebbles'
import { openRewards } from './garden-fixture'

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
// A sheet that closes leaves a copy of itself behind for its exit motion.
afterEach(() => { cleanup(); document.body.replaceChildren() })

const renderSheet = ({ rewards = openRewards, claim = async () => null, close = () => {} }: { rewards?: GardenRewards; claim?: (action: string) => Promise<unknown>; close?: () => void } = {}) =>
  render(<MemoryRouter><Routes>
    <Route path="/" element={<EarnPebbles rewards={rewards} disabled={false} claim={claim} close={close} error="" refresh={() => {}} />} />
    <Route path="/messages" element={<p>Messages page</p>} />
    <Route path="/messages/requests" element={<p>Requests page</p>} />
  </Routes></MemoryRouter>)

it('links the Accept a connection row to message requests and closes the sheet', () => {
  const close = vi.fn()
  renderSheet({ close })
  const link = screen.getByRole('link', { name: 'Accept a connection' })
  expect(link.getAttribute('href')).toBe('/messages/requests')
  fireEvent.click(link)
  expect(close).toHaveBeenCalled()
  expect(screen.getByText('Requests page')).toBeTruthy()
})

it('links the Message a connection row to Messages', () => {
  renderSheet()
  const link = screen.getByRole('link', { name: 'Message a connection' })
  expect(link.getAttribute('href')).toBe('/messages')
  fireEvent.click(link)
  expect(screen.getByText('Messages page')).toBeTruthy()
})

it('marks the days of this week that have a check-in, and counts them towards five', () => {
  renderSheet({ rewards: { ...openRewards, checkedIn: true, checkInDays: ['2026-11-02', '2026-11-05'] } })
  expect(screen.getByText('2 / 5 days')).toBeTruthy()
  const days = within(screen.getByRole('list', { name: 'This week’s check-ins' })).getAllByRole('listitem')
  expect(days.map(day => day.getAttribute('aria-label'))).toEqual([
    'Monday: checked in', 'Tuesday: not checked in', 'Wednesday: not checked in', 'Thursday: checked in',
    'Friday: not checked in', 'Saturday: not checked in', 'Sunday: not checked in',
  ])
  expect(days.map(day => day.getAttribute('aria-current'))).toEqual([null, null, null, 'date', null, null, null])
  expect(screen.getByRole('button', { name: 'Collected' }).hasAttribute('disabled')).toBe(true)
})

it('offers the reward for finishing onboarding, and says when Pebbles were added', async () => {
  const claim = vi.fn(async () => ({ balance: 400 }))
  renderSheet({ claim })
  fireEvent.click(screen.getByRole('button', { name: 'Collect' }))
  expect(claim).toHaveBeenCalledWith('profile-reward')
  expect(await screen.findByText('Pebbles added to your Garden.')).toBeTruthy()
})

it('files the reward for finishing onboarding under Collected once it was', () => {
  renderSheet({ rewards: { ...openRewards, profileClaimed: true } })
  expect(screen.queryByRole('button', { name: 'Collect' })).toBeNull()
  expect(screen.getByText('Collected (1)')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Collected' }).hasAttribute('disabled')).toBe(true)
})

it('says nothing was added when a reward was not collected', async () => {
  const claim = vi.fn(async () => null)
  renderSheet({ claim })
  fireEvent.click(screen.getByRole('button', { name: 'Check in' }))
  await vi.waitFor(() => expect(claim).toHaveBeenCalledWith('check-in'))
  expect(screen.queryByText('Pebbles added to your Garden.')).toBeNull()
})

it('offers a social reward only when the account says one can be collected', () => {
  renderSheet({ rewards: { ...openRewards, social: { connectionsClaimed: 1, connectionAvailable: true, keepInTouchClaimed: false, keepInTouchAvailable: true } } })
  expect(screen.getByText('1 / 2 collected this week')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Collect connection reward' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Collect keep-in-touch reward' }).hasAttribute('disabled')).toBe(false)
  expect(screen.queryByRole('link', { name: 'Accept a connection' })).toBeNull()
})
