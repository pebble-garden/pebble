import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import Web from '../../src/web/App'
import Mobile from '../../src/mobile/App'


function Location() {
  return <output aria-label="Current URL">{useLocation().pathname}</output>
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['/', '/login', '/messages', '/auth/confirm'])('web %s stays public and links out to the mobile app without an auth form', async path => {
  render(<MemoryRouter initialEntries={[path]}><Web /><Location /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name: 'Make friends on campus' })).toBeTruthy()
  const install = screen.getByRole('link', { name: 'Get the Pebble App' })
  expect(install.getAttribute('href')).toBe('https://play.google.com/store/apps')
  // The event pages link to /#install.
  expect(install.id).toBe('install')
  expect(screen.queryByRole('link', { name: /Sign in/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  expect(screen.getByLabelText('Current URL').textContent).toBe('/')
})

it('landing examples never call APIs, touch account storage or offer controls that do nothing', () => {
  const fetch = vi.fn(), write = vi.spyOn(Storage.prototype, 'setItem')
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter><Web /></MemoryRouter>)
  const discover = screen.getByRole('img', { name: /^Example of Discover/ })
  expect([...discover.querySelectorAll('button')].every(button => button.closest('[inert]'))).toBe(true)
  expect(screen.getByRole('group', { name: 'Example events' }).textContent).toContain('Board game night')
  // Visitors load nothing from another site.
  expect([...document.images].map(image => new URL(image.src).origin).filter(origin => origin !== location.origin)).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  write.mockRestore()
})

it('landing colors match the launch tokens', () => {
  const tokens = (path: string) => new Map([...readFileSync(path, 'utf8').matchAll(/^ {2}(--[\w-]+): (.+);$/gm)].map(([, name, value]) => [name, value]))
  const launch = tokens('src/design/tokens/launch.css'), landing = tokens('src/web/landing.css')
  const shared = [...landing].filter(([name]) => launch.has(name))
  expect(shared.length).toBeGreaterThan(10)
  for (const [name, value] of shared) expect(value, name).toBe(launch.get(name))
})

it('web event browsing reads only the public registry', async () => {
  const event = {
    id: 'a0000000-0000-4000-8000-000000000001', title: 'Campus coffee walk',
    description: 'Meet at the library.', category: 'Social', startsAt: '2099-01-01T12:00:00Z', endsAt: null,
    locationName: 'Library', address: null, city: null, imageUrl: null,
    source: 'campus', sourceUrl: 'https://example.com/event', status: 'active', distanceMiles: null,
  }
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('?')
    ? { items: [event], categories: ['Social'], nextCursor: null }
    : event)))
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter initialEntries={['/explore']}><Web /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name: event.title })).toBeTruthy()
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/events?'), expect.anything())
  expect(screen.getByRole('link', { name: 'Get Pebble' }).getAttribute('href')).toBe('/#install')
  fireEvent.click(screen.getByRole('link', { name: 'Campus coffee walk: see event' }))
  expect(await screen.findByText('Meet at the library.')).toBeTruthy()
  expect(fetch.mock.calls.every(([url]) => url.startsWith('/api/events'))).toBe(true)
})

it('signed-out mobile asks the API who is signed in, then opens directly at login', async () => {
  const fetch = vi.fn(async (url: string) => Response.json(url === '/api/auth/providers' ? { google: false } : null))
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter><Mobile /><Location /></MemoryRouter>)
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy()
  expect(fetch).toHaveBeenCalledWith('/api/auth/get-session', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }))
  expect(screen.getByLabelText('Current URL').textContent).toBe('/login')
  expect(screen.queryByRole('heading', { name: 'Make friends on campus' })).toBeNull()
})
