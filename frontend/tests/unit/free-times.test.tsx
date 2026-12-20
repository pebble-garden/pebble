import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FreeTimes } from '../../src/features/matchmaking/FreeTimes'

const client = vi.hoisted(() => ({ windows: vi.fn(), saveWindows: vi.fn() }))
vi.mock('../../src/features/matchmaking/schedule-client', () => ({ scheduleClient: client }))

const monday = { dayOfWeek: 1, startTime: '09:00:00', endTime: '11:00:00' }

beforeEach(() => {
  client.windows.mockReset().mockResolvedValue({ windows: [monday] })
  client.saveWindows.mockReset().mockImplementation(async (windows: unknown) => ({ windows }))
})
afterEach(cleanup)

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const times = () => [...document.querySelectorAll<HTMLInputElement>('input[type="time"]')]

it('shows the saved free times and saves an added one with the rest', async () => {
  const saved = vi.fn()
  render(<FreeTimes disabled={false} onSaved={saved}/>)
  await waitFor(() => expect(times()[0]?.value).toBe('09:00'))
  expect((screen.getByRole('button', { name: 'Save free times' }) as HTMLButtonElement).disabled).toBe(true)
  press('Add a time')
  fireEvent.change(screen.getAllByRole('combobox', { name: 'Day' })[1]!, { target: { value: '5' } })
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'Ends at midnight' })[1]!)
  press('Save free times')
  expect(await screen.findByText('Free times saved.')).toBeTruthy()
  expect(client.saveWindows).toHaveBeenCalledExactlyOnceWith(
    [monday, { dayOfWeek: 5, startTime: '12:00:00', endTime: '24:00:00' }], expect.any(AbortSignal))
  expect(saved).toHaveBeenCalledOnce()
})

it('refuses to save times that overlap on one day or end before they start', async () => {
  render(<FreeTimes disabled={false} onSaved={vi.fn()}/>)
  await waitFor(() => expect(times()).toHaveLength(2))
  press('Add a time')
  fireEvent.change(times()[2]!, { target: { value: '10:00' } })
  expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([
    'This time overlaps time 2 on Monday.', 'This time overlaps time 1 on Monday.'])
  expect((screen.getByRole('button', { name: 'Save free times' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(times()[2]!, { target: { value: '12:00' } })
  fireEvent.change(times()[3]!, { target: { value: '11:30' } })
  expect(screen.getByRole('alert').textContent).toBe('Choose valid times, with the end after the start.')
  expect(client.saveWindows).not.toHaveBeenCalled()
})

it('offers a reload when the free times cannot be loaded', async () => {
  client.windows.mockRejectedValueOnce(new Error('offline'))
  render(<FreeTimes disabled={false} onSaved={vi.fn()}/>)
  expect((await screen.findByRole('alert')).textContent).toBe('Your free times couldn’t be loaded.')
  press('Reload free times')
  await waitFor(() => expect(times()[0]?.value).toBe('09:00'))
})

it('keeps the saved times when a save is refused', async () => {
  client.saveWindows.mockRejectedValueOnce(new Error('Free times on the same day cannot overlap.'))
  render(<FreeTimes disabled={false} onSaved={vi.fn()}/>)
  await waitFor(() => expect(times()).toHaveLength(2))
  press('Remove')
  press('Save free times')
  expect((await screen.findByRole('alert')).textContent).toBe('Free times on the same day cannot overlap.')
  expect(screen.queryByText('Free times saved.')).toBeNull()
})
