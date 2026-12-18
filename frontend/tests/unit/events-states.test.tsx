import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { EventDetail, Events } from '../../src/features/events/Events'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const base = { id: '11111111-1111-4111-8111-111111111111', source: 'qa', distanceMiles: null, title: 'Festival', description: 'd', category: 'Music', status: 'active', imageUrl: null, sourceUrl: null, locationName: 'Park', address: null, city: 'Town', endsAt: new Date(Date.now() + 5 * 3600e3).toISOString() }
function stub(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
}
function wrap(ui: React.ReactNode, path = '/events') {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></QueryClientProvider>)
}

it('labels only a started event as happening now on its card', async () => {
  stub(200, { items: [{ ...base, startsAt: new Date(Date.now() - 3600e3).toISOString() }, { ...base, id: '22222222-2222-4222-8222-222222222222', title: 'Later', startsAt: new Date(Date.now() + 86400e3).toISOString() }], categories: [], nextCursor: null })
  wrap(<Events />)
  await screen.findByText('Festival')
  expect(screen.getAllByText('Happening now')).toHaveLength(1)
})

it('pages through the directory, starting each page where the one before it ended', async () => {
  const urls: string[] = []
  const startsAt = new Date(Date.now() + 86400e3).toISOString()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url)
    const second = url.includes('cursor=after-first')
    return Response.json({ items: [{ ...base, title: second ? 'Second page' : 'First page', startsAt }], categories: ['Music'], nextCursor: second ? null : 'after-first' })
  }))
  wrap(<Events />)
  await screen.findByText('First page')
  expect(screen.getByText('Page 1')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous' }).disabled).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('Second page')
  expect(screen.getByText('Page 2')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous' }).disabled).toBe(false)
  expect(urls).toEqual(['/api/events?limit=12', '/api/events?limit=12&cursor=after-first'])
})

it('opens a page past the end as an empty one that leads back', async () => {
  stub(200, { items: [{ ...base, startsAt: new Date(Date.now() + 86400e3).toISOString() }], categories: ['Music'], nextCursor: null })
  wrap(<Events />, '/events?page=3')
  await screen.findByText('No events here yet.')
  expect(screen.getByText('Page 3')).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous' }).disabled).toBe(false)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true)
})

it('explains an unavailable event calmly without a reload button', async () => {
  stub(404, { error: { code: 'not_found', message: 'This event is no longer available.' } })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await screen.findByText('This event is no longer available')
  expect(screen.getByRole('link', { name: 'Browse events' }).getAttribute('href')).toBe('/events')
  expect(screen.queryByRole('button', { name: /reload/i })).toBeNull()
})

it('treats an address that names no event like an event that is gone', async () => {
  stub(400, { error: { code: 'invalid_request', message: 'Invalid eventId.' } })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/not-an-event')
  await screen.findByText('This event is no longer available')
  expect(screen.queryByRole('button', { name: /reload/i })).toBeNull()
})

it('keeps reload for temporary failures', async () => {
  stub(500, { error: { code: 'internal_error', message: 'Something went wrong.' } })
  wrap(<Routes><Route path="/events/:id" element={<EventDetail />} /></Routes>, '/events/11111111-1111-4111-8111-111111111111')
  await waitFor(() => expect(screen.getByRole('button', { name: /reload/i })).toBeTruthy())
})
