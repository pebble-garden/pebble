import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSession } from '../../src/auth/session-store'
import { ProfileSettings } from '../../src/ui/Settings'
import { defaultSettings, settingsApi } from './settings-fixture'

const account = vi.hoisted(() => ({ birthdate: '2000-01-01' }))
vi.mock('../../src/ui/current', () => ({
  useCurrent: () => ({ account: { profile: { birthdate: account.birthdate } }, busy: false, session: { user: { id: 'owner', email: 'owner@example.test' }, access_token: 'owner' } }),
}))

let api: ReturnType<typeof settingsApi>
beforeEach(() => {
  account.birthdate = '2000-01-01'
  api = settingsApi()
  setSession({ user: { id: 'owner', email: 'owner@example.test' }, access_token: 'owner' })
})
afterEach(() => { cleanup(); setSession(null); vi.unstubAllGlobals() })

const open = (section: 'discovery' | 'notifications') =>
  render(<MemoryRouter initialEntries={[`/profile?section=${section}`]}><ProfileSettings section={section} /></MemoryRouter>)
const toggle = (name: string) => screen.getByRole('switch', { name }) as HTMLInputElement
const names = () => screen.getAllByRole('switch').map(input => input.closest('label')!.textContent)

it('shows the notification switches as they are saved', async () => {
  api.state.stored = { revision: 2, settings: { ...defaultSettings, matches: true } }
  open('notifications')
  expect(screen.getByText('Loading saved preferences')).toBeTruthy()
  await waitFor(() => expect(names()).toEqual(['Notifications', 'Message notifications', 'Match notifications']))
  expect(toggle('Notifications').checked).toBe(true)
  expect(toggle('Message notifications').checked).toBe(false)
  expect(toggle('Match notifications').checked).toBe(true)
  expect(screen.queryByText('Loading saved preferences')).toBeNull()
})

it('shows the discovery switches, and Dating only to an adult', async () => {
  open('discovery')
  await waitFor(() => expect(names()).toEqual(['Discovery', 'Allow device location for search areas', 'Friends discovery', 'Dating discovery']))
  cleanup()
  account.birthdate = `${new Date().getFullYear() - 17}-01-01`
  open('discovery')
  await waitFor(() => expect(names()).toEqual(['Discovery', 'Allow device location for search areas', 'Friends discovery']))
})

it('saves a switch as soon as it changes and leaves every other switch as it was saved', async () => {
  api.state.stored = { revision: 5, settings: { ...defaultSettings, messages: true, availability: false } }
  open('discovery')
  fireEvent.click(await screen.findByRole('switch', { name: 'Allow device location for search areas' }))
  expect(screen.getByText(/asks for device permission and enables this setting/)).toBeTruthy()
  expect((await screen.findByRole('status')).textContent).toBe('Preferences saved.')
  expect(api.puts().map(call => call.body)).toEqual([{ expectedRevision: 5, settings: { ...defaultSettings, messages: true, availability: false, location: true } }])
  expect(toggle('Allow device location for search areas').checked).toBe(true)

  fireEvent.click(toggle('Friends discovery'))
  await waitFor(() => expect(screen.getAllByRole('status').map(note => note.textContent)).toContain('Detailed preferences saved.'))
  expect(api.puts()[1]!.body).toEqual({ expectedRevision: 6, settings: { ...defaultSettings, messages: true, availability: false, location: true, friendsDiscovery: false } })
  expect(toggle('Friends discovery').checked).toBe(false)
})

it('locks the switches when the settings changed elsewhere, until the saved ones are reloaded', async () => {
  open('notifications')
  const master = await screen.findByRole('switch', { name: 'Notifications' }) as HTMLInputElement
  api.state.stored = { revision: 1, settings: { ...defaultSettings, messages: true } }
  fireEvent.click(master)
  expect((await screen.findByRole('alert')).textContent).toBe('Saved preferences changed. Reload saved preferences to replace this draft before saving.')
  // The choice that was not saved stays visible, and nothing can be changed.
  expect(master.checked).toBe(false)
  expect(screen.getAllByRole('switch').every(input => (input as HTMLInputElement).closest('fieldset')!.disabled)).toBe(true)
  expect(screen.queryByRole('status')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Reload saved data' }))
  await waitFor(() => expect(toggle('Message notifications').checked).toBe(true))
  expect(toggle('Notifications').checked).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(toggle('Notifications').closest('fieldset')!.disabled).toBe(false)
})

it('offers a reload when the settings cannot be read', async () => {
  api.state.onRead = async () => { throw new TypeError('Disconnected') }
  open('discovery')
  expect((await screen.findByRole('alert')).textContent).toBe('Detailed preferences are unavailable. Last confirmed values, if any, are kept. Reload saved preferences before saving.')
  expect(screen.queryAllByRole('switch')).toEqual([])
  api.state.onRead = null
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved data' }))
  expect(await screen.findByRole('switch', { name: 'Discovery' })).toBeTruthy()
})
