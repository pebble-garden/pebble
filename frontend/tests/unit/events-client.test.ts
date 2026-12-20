import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import type { EventsPage, LiveEvent } from '../../../shared/events'
import { calendarLink, eventImagePlaceholder, eventsPageKey, getEvent, loadEventsPage, safeImage } from '../../src/features/events/client'

afterEach(() => vi.unstubAllGlobals())
const unavailable = 'Events are unavailable. Try again.'

const event: LiveEvent = {
  id: 'a0000000-0000-4000-8000-000000000001', title: 'Campus concert', description: null, category: 'Music', startsAt: '2026-11-14T17:00:00.000Z', endsAt: null,
  locationName: 'Staller Center', address: null, city: 'Stony Brook', imageUrl: null, source: 'sbengaged', sourceUrl: null, status: 'active', distanceMiles: null,
}
const page = (nextCursor: string | null, items: LiveEvent[] = [event]): EventsPage => ({ items, nextCursor, categories: ['Music'] })
const failure = (status: number, code: string, message: string, headers?: Record<string, string>) => Response.json({ error: { code, message } }, { status, headers })

/** Stubs the network with the given answers in order and returns the URLs asked for. */
function answers(...responses: (Response | Error)[]) {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url)
    const next = responses.shift()
    if (!next) throw new Error(`unexpected request: ${url}`)
    if (next instanceof Error) throw next
    return next
  }))
  return urls
}

it('encodes calendar text and normalizes offset event times to UTC', () => {
  const url = new URL(calendarLink({ title: 'Music & coffee / #1', startsAt: '2026-11-14T12:00:00-05:00', endsAt: '2026-11-14T15:00:00-05:00', locationName: 'Hall & garden', address: '1 Main St', city: 'Stony Brook' })!)
  expect(url.origin).toBe('https://calendar.google.com')
  expect(url.searchParams.get('text')).toBe('Music & coffee / #1')
  expect(url.searchParams.get('dates')).toBe('20261114T170000Z/20261114T200000Z')
  expect(url.searchParams.get('location')).toBe('Hall & garden, 1 Main St, Stony Brook')
})
it.each([null, 'invalid', '2026-11-14T10:00:00Z'])('uses a two-hour calendar duration for unusable end %s', endsAt => {
  const url = new URL(calendarLink({ title: 'Event', startsAt: '2026-11-14T12:00:00Z', endsAt, locationName: null, address: null, city: null })!)
  expect(url.searchParams.get('dates')).toBe('20261114T120000Z/20261114T140000Z')
})
it.each([null, 'invalid'])('does not offer a calendar link for unusable start %s', startsAt => {
  expect(calendarLink({ title: 'Event', startsAt, endsAt: null, locationName: null, address: null, city: null })).toBeNull()
})

it('allows bundled event photos without accepting arbitrary local or script URLs', () => {
  expect(safeImage('/pebble/event-picnic.jpg')).toBe('/pebble/event-picnic.jpg')
  for (const value of ['/private/file', '//other.example/image.jpg', 'javascript:alert(1)', '/pebble/../private.jpg']) {
    expect(safeImage(value)).toBe(eventImagePlaceholder)
  }
})

it('reads the first page of the directory, twelve events at a time, with no session', async () => {
  const urls = answers(Response.json(page('after-first')))
  await expect(loadEventsPage(new QueryClient(), '', 1)).resolves.toEqual(page('after-first'))
  expect(urls).toEqual(['/api/events?limit=12'])
  const request = vi.mocked(fetch).mock.calls[0][1]!
  expect(request.method).toBe('GET')
  expect(request.headers).toEqual({})
})

it('asks for the chosen category', async () => {
  const urls = answers(Response.json(page(null)))
  await loadEventsPage(new QueryClient(), 'Arts & Crafts', 1)
  expect(urls).toEqual(['/api/events?limit=12&category=Arts+%26+Crafts'])
})

it('starts a page where the cached page before it ended', async () => {
  const client = new QueryClient()
  client.setQueryData(eventsPageKey('Music', 1), page('after-first'))
  const urls = answers(Response.json(page('after-second')))
  await expect(loadEventsPage(client, 'Music', 2)).resolves.toEqual(page('after-second'))
  expect(urls).toEqual(['/api/events?limit=12&category=Music&cursor=after-first'])
})

it('finds where a page starts by reading past the events before it when the cache has no page before', async () => {
  const urls = answers(Response.json(page('after-24')), Response.json(page(null)))
  await expect(loadEventsPage(new QueryClient(), '', 3)).resolves.toEqual(page(null))
  expect(urls).toEqual(['/api/events?limit=24', '/api/events?limit=12&cursor=after-24'])
})

it('reads past a hundred events at a time', async () => {
  const urls = answers(Response.json(page('after-100')), Response.json(page('after-108')), Response.json(page('after-120')))
  await loadEventsPage(new QueryClient(), '', 10)
  expect(urls).toEqual(['/api/events?limit=100', '/api/events?limit=8&cursor=after-100', '/api/events?limit=12&cursor=after-108'])
})

it('shows a page past the end of the directory as empty', async () => {
  const client = new QueryClient()
  client.setQueryData(eventsPageKey('', 1), page(null))
  const cached = answers()
  await expect(loadEventsPage(client, '', 2)).resolves.toEqual(page(null, []))
  expect(cached).toEqual([])

  const cold = answers(Response.json(page(null)))
  await expect(loadEventsPage(new QueryClient(), '', 4)).resolves.toEqual(page(null, []))
  expect(cold).toEqual(['/api/events?limit=36'])
})

it('reads one event', async () => {
  const urls = answers(Response.json(event))
  await expect(getEvent(event.id)).resolves.toEqual(event)
  expect(urls).toEqual([`/api/events/${event.id}`])
})

it.each([
  [404, 'not_found', 'This event is no longer available.'],
  [400, 'invalid_request', 'Invalid eventId.'],
])('answers null for an event the directory does not have (%i %s)', async (status, code, message) => {
  answers(failure(status, code, message))
  await expect(getEvent('not-an-event')).resolves.toBeNull()
})

it('replaces an HTML gateway response with an understandable events error', async () => {
  answers(new Response('<html><body>Bad gateway</body></html>', { status: 502, headers: { 'Content-Type': 'text/html' } }))
  await expect(getEvent(event.id)).rejects.toMatchObject({ message: unavailable, status: 502, code: 'invalid_response' })
})

it('replaces browser network diagnostics with an understandable events error', async () => {
  answers(new TypeError('Failed to fetch'))
  await expect(loadEventsPage(new QueryClient(), '', 1)).rejects.toMatchObject({ message: unavailable, status: 0, code: 'network' })
})

it.each(['invalid JSON', 'invalid event data'])('normalizes a successful response containing %s', async kind => {
  answers(kind === 'invalid JSON' ? new Response('broken JSON') : Response.json({ ...event, title: 42 }))
  await expect(getEvent(event.id)).rejects.toMatchObject({ message: unavailable, code: 'invalid_response' })
})

it('keeps a server failure retryable instead of calling the event gone', async () => {
  answers(failure(500, 'internal_error', 'Something went wrong.'))
  await expect(getEvent(event.id)).rejects.toMatchObject({ message: unavailable, status: 500, code: 'internal_error' })
})

it('says so when the reader has asked too often, with how long to wait', async () => {
  answers(failure(429, 'rate_limited', 'Too many attempts. Please wait and try again.', { 'Retry-After': '42' }))
  await expect(loadEventsPage(new QueryClient(), '', 1)).rejects.toMatchObject({ message: 'Too many attempts. Please wait and try again.', status: 429, code: 'rate_limited', retryAfterSeconds: 42 })
})

it('preserves cancellation so leaving a page does not become a service error', async () => {
  const controller = new AbortController()
  const cancelled = new DOMException('The request was aborted.', 'AbortError')
  vi.stubGlobal('fetch', vi.fn(async () => { controller.abort(); throw cancelled }))
  await expect(getEvent(event.id, controller.signal)).rejects.toBe(cancelled)
})
