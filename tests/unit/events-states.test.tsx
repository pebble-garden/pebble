import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { EventDetail, Events } from '../../src/ui/Events'

vi.mock('../../src/supabase', () => ({ supabase: null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const base = { id: '11111111-1111-4111-8111-111111111111', source: 'qa', distance_miles: null, title: 'Festival', description: 'd', category: 'Music', status: 'active', image_url: null, source_url: null, location_name: 'Park', address: null, city: 'Town', ends_at: new Date(Date.now() + 5 * 3600e3).toISOString() }
function stub(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
}
function wrap(ui: React.ReactNode, path = '/events') {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></QueryClientProvider>)
}
const later = { ...base, id: '22222222-2222-4222-8222-222222222222', title: 'Later', category: 'Workshop', starts_at: new Date(Date.now() + 3 * 86400e3).toISOString(), ends_at: null }

it('puts a started event under Happening now and makes no promise about people', async () => {
  stub(200, { events: [{ ...base, starts_at: new Date(Date.now() - 3600e3).toISOString() }, later], categories: [], page: 1, hasMore: false })
  wrap(<Events />)
  const live = await screen.findByRole('region', { name: 'Happening now' })
  expect(within(live).getByRole('heading', { name: 'Festival' })).toBeTruthy()
  expect(within(live).getByText('Now')).toBeTruthy()
  expect(screen.queryByText(/looking for company|event & people/i)).toBeNull()
  expect(screen.getByText('2 events')).toBeTruthy()
})

it('filters by type and search on the device and offers a way back', async () => {
  stub(200, { events: [{ ...base, starts_at: new Date(Date.now() + 3600e3).toISOString() }, later], categories: [], page: 1, hasMore: false })
  wrap(<Events />)
  await screen.findByRole('heading', { name: 'Later' })
  fireEvent.click(screen.getByRole('button', { name: 'Learn' }))
  expect(screen.queryByRole('heading', { name: 'Festival' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Learn' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search events' }), { target: { value: 'nothing like this' } })
  expect(screen.getByRole('heading', { name: 'No events match' })).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0])
  expect(screen.getByRole('heading', { name: 'Festival' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Later' })).toBeTruthy()
})

it('points to the next event when a time window is empty', async () => {
  stub(200, { events: [later], categories: [], page: 1, hasMore: false })
  wrap(<Events />, '/events?when=today')
  await screen.findByRole('heading', { name: 'Nothing today' })
  fireEvent.click(screen.getByRole('button', { name: 'Show all upcoming' }))
  expect(await screen.findByRole('heading', { name: 'Later' })).toBeTruthy()
})

it('says so when there are no events at all', async () => {
  stub(200, { events: [], categories: [], page: 1, hasMore: false })
  wrap(<Events />)
  expect(await screen.findByRole('heading', { name: 'Quiet on campus right now' })).toBeTruthy()
})

it('shows facts and folds a long description on the detail page', async () => {
  stub(200, { ...base, starts_at: new Date(Date.now() + 86400e3).toISOString(), ends_at: null, description: 'Line\n'.repeat(12), source_url: 'https://example.test/e' })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await screen.findByRole('heading', { name: 'Festival', level: 1 })
  expect(screen.getByText('Park')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Add to calendar' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'View listing' }).getAttribute('href')).toBe('https://example.test/e')
  const more = screen.getByRole('button', { name: 'Show more' })
  fireEvent.click(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
})

it('offers no calendar link once an event has started', async () => {
  stub(200, { ...base, starts_at: new Date(Date.now() - 3600e3).toISOString() })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await screen.findByRole('heading', { name: 'Festival', level: 1 })
  expect(screen.queryByRole('link', { name: 'Add to calendar' })).toBeNull()
})

it('explains an unavailable event calmly without a reload button', async () => {
  stub(404, { error: 'This event is no longer available.' })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await screen.findByText('This event is no longer available')
  expect(screen.getByRole('link', { name: 'Browse events' }).getAttribute('href')).toBe('/events')
  expect(screen.queryByRole('button', { name: /reload/i })).toBeNull()
})

it('keeps reload for temporary failures', async () => {
  stub(500, { error: 'Events are unavailable. Try again.' })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await waitFor(() => expect(screen.getByRole('button', { name: /reload/i })).toBeTruthy())
})
