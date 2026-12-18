import type { QueryClient } from '@tanstack/react-query'
import { MAX_PAGE_SIZE } from '../../../../shared/api'
import { EventSchema, EventsPageSchema, type EventsPage, type LiveEvent } from '../../../../shared/events'
import { ApiRequestError, authorizedRequest } from '../../auth/authorizedRequest'

// The events directory is open to everyone: these reads need no session, and the public site
// makes them too.

/** How many events one page of the directory shows. */
export const EVENTS_PAGE_SIZE = 12

const UNAVAILABLE = 'Events are unavailable. Try again.'

/** Runs a read of the directory. A failure keeps its code and says what the events screens show. */
async function read<T>(request: Promise<T>) {
  try { return await request } catch (failure) {
    if (!(failure instanceof ApiRequestError)) throw failure
    throw new ApiRequestError(failure.code === 'rate_limited' ? failure.message : UNAVAILABLE, failure.status, failure.code, failure.details, failure.retryAfterSeconds)
  }
}

/** Events of the directory, soonest first, starting at `cursor` or at the top. */
function listEvents(query: { category: string; cursor?: string; limit: number }, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(query.limit) })
  if (query.category) params.set('category', query.category)
  if (query.cursor) params.set('cursor', query.cursor)
  return read(authorizedRequest(`/api/events?${params}`, EventsPageSchema, { signal }))
}

/** The cache key of a page of the directory. `category` is '' for every category. */
export const eventsPageKey = (category: string, page: number) => ['events', category, page]

/**
 * Page `page` of the directory, counted from 1. A page starts where the one before it ended.
 * That place comes from the page before when the cache holds it; otherwise it is found by
 * reading past everything before the page, a hundred events at a time. A page past the end of
 * the directory is empty.
 */
export async function loadEventsPage(client: QueryClient, category: string, page: number, signal?: AbortSignal): Promise<EventsPage> {
  const before = page > 1 ? client.getQueryData<EventsPage>(eventsPageKey(category, page - 1)) : undefined
  if (before?.nextCursor === null) return { ...before, items: [] }
  let cursor = before?.nextCursor ?? undefined
  for (let ahead = before ? 0 : (page - 1) * EVENTS_PAGE_SIZE; ahead > 0; ahead -= MAX_PAGE_SIZE) {
    const passed = await listEvents({ category, cursor, limit: Math.min(ahead, MAX_PAGE_SIZE) }, signal)
    if (passed.nextCursor === null) return { ...passed, items: [] }
    cursor = passed.nextCursor
  }
  return listEvents({ category, cursor, limit: EVENTS_PAGE_SIZE }, signal)
}

/**
 * One event, or null when the directory does not have it: it is over, its source no longer
 * lists it, or the id never was one. A failure to find out rejects instead, and can be retried.
 */
export async function getEvent(id: string, signal?: AbortSignal): Promise<LiveEvent | null> {
  try { return await read(authorizedRequest(`/api/events/${encodeURIComponent(id)}`, EventSchema, { signal })) } catch (failure) {
    if (failure instanceof ApiRequestError && (failure.code === 'not_found' || failure.code === 'invalid_request')) return null
    throw failure
  }
}

export const eventImagePlaceholder = '/images/event-placeholder.svg'
export function safeImage(url: string | null) {
  if (url && /^\/pebble\/event-(picnic|music|pottery)\.jpg$/.test(url)) return url
  if (url && /^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return url
    } catch { /* Missing/invalid source artwork uses the local neutral placeholder. */ }
  }
  return eventImagePlaceholder
}
export function sourceLink(url: string | null) {
  return url?.startsWith('https://') || url?.startsWith('http://') ? url : null
}
export function eventDate(start: string | null, end: string | null) {
  if (!start) return 'Date to be announced'
  const date = new Date(start)
  if (Number.isNaN(date.getTime())) return 'Date to be announced'
  const finish = end ? new Date(end) : null
  const until = finish && !Number.isNaN(finish.getTime()) ? finish : null
  const day: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', year: until && until.getFullYear() !== date.getFullYear() ? 'numeric' : undefined }
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }
  const when = date.toLocaleString(undefined, { ...day, ...time })
  if (!until) return when
  // Same-day ranges stay compact; multi-day ranges name the ending date.
  return `${when} – ${until.toLocaleString(undefined, until.toDateString() === date.toDateString() ? time : { ...day, ...time })}`
}

// Link that opens Google Calendar's "new event" screen prefilled. Null when there is no usable start time.
export function calendarLink(event: Pick<LiveEvent, 'title' | 'startsAt' | 'endsAt' | 'locationName' | 'address' | 'city'>) {
  const start = Date.parse(event.startsAt ?? '')
  if (!Number.isFinite(start)) return null
  const end = Date.parse(event.endsAt ?? '')
  // No usable end time: assume two hours.
  const finish = Number.isFinite(end) && end > start ? end : start + 2 * 60 * 60 * 1000
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${stamp(start)}/${stamp(finish)}`,
    location: [event.locationName, event.address, event.city].filter(Boolean).join(', '),
  })
  return `https://calendar.google.com/calendar/render?${params}`
}
