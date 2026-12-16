import { EventsResponseSchema, type LiveEvent } from '../../../shared/events'
import { eventImagePlaceholder, eventRequest, safeImage } from './client'

/** The source poster URL, or null when there is no usable one. */
export function posterUrl(url: string | null) {
  const src = safeImage(url)
  return src === eventImagePlaceholder ? null : src
}

/** The directory loads every live event once and filters on the device, so time
 * windows, types and search answer instantly. The API caps a page at 50. */
export const eventsQueryKey = ['events', 'directory'] as const
const pageSize = 50, maxPages = 4

export async function loadAllEvents(signal?: AbortSignal) {
  const events: LiveEvent[] = [], seen = new Set<string>()
  let more = true
  for (let page = 1; more && page <= maxPages; page++) {
    const result = await eventRequest(`?page=${page}&limit=${pageSize}`, EventsResponseSchema, { signal })
    for (const event of result.events) if (!seen.has(event.id)) { seen.add(event.id); events.push(event) }
    more = result.hasMore
  }
  return { events, truncated: more }
}

// Types -------------------------------------------------------------------

export type EventType = 'social' | 'sports' | 'arts' | 'learn' | 'wellness' | 'clubs' | 'other'
export const eventTypes: { key: Exclude<EventType, 'other'>; label: string }[] = [
  { key: 'social', label: 'Social' },
  { key: 'sports', label: 'Sports' },
  { key: 'arts', label: 'Arts & shows' },
  { key: 'learn', label: 'Learn' },
  { key: 'wellness', label: 'Wellness' },
  { key: 'clubs', label: 'Clubs' },
]
export const typeLabel = (type: EventType) => eventTypes.find(item => item.key === type)?.label ?? 'Event'

// Source categories are free text (SB Engaged uses about 25). Exact matches first,
// then keywords, so a new upstream label still lands somewhere sensible.
const exact: Record<string, EventType> = {
  'social': 'social', 'game night/trivia': 'social', 'festival': 'social', 'fundraiser': 'social',
  'dinner/gala': 'social', 'ceremony': 'social', 'trip/excursion': 'social', 'party': 'social', 'food': 'social', 'outdoors': 'social',
  'sports/athletic activity': 'sports', 'competition/tournament': 'sports',
  'performance/showcase': 'arts', 'rehearsal/practice': 'arts', 'screening': 'arts', 'music': 'arts', 'arts': 'arts', 'creative': 'arts',
  'workshop': 'learn', 'workshops': 'learn', 'training': 'learn', 'info session/panel': 'learn', 'lecture': 'learn',
  'tour': 'learn', 'study session/group': 'learn', 'office hours': 'learn', 'orientation': 'learn',
  'health clinic/screening': 'wellness', 'worship/religious service': 'wellness',
  'meeting': 'clubs', 'tabling': 'clubs', 'drop-in/open space': 'clubs',
}
const keywords: [RegExp, EventType][] = [
  [/sport|athlet|tournament|game day|fitness|intramural|ball\b|soccer|hockey|tennis|swim|lacrosse|\brun\b|yoga/, 'sports'],
  [/health|wellness|clinic|worship|relig|medit/, 'wellness'],
  [/music|concert|perform|show|film|movie|art|dance|theat|rehears/, 'arts'],
  [/workshop|lecture|panel|class|study|career|training|tour|session|seminar/, 'learn'],
  [/meeting|club|tabling|drop-in|council/, 'clubs'],
  [/social|party|game|trivia|food|dinner|festival|trip|outdoor|mixer/, 'social'],
]
export function eventType(category: string | null | undefined): EventType {
  const value = (category ?? '').trim().toLowerCase()
  if (!value) return 'other'
  return exact[value] ?? keywords.find(([pattern]) => pattern.test(value))?.[1] ?? 'other'
}
export function parseType(value: string | null): Exclude<EventType, 'other'> | null {
  return eventTypes.find(item => item.key === value)?.key ?? null
}

// Time --------------------------------------------------------------------

export type When = 'any' | 'today' | 'week' | 'weekend'
export const whenOptions: { key: When; label: string; empty: string }[] = [
  { key: 'any', label: 'Any time', empty: 'coming up' },
  { key: 'today', label: 'Today', empty: 'today' },
  { key: 'week', label: 'Next 7 days', empty: 'in the next 7 days' },
  { key: 'weekend', label: 'This weekend', empty: 'this weekend' },
]
export const parseWhen = (value: string | null): When => whenOptions.find(item => item.key === value)?.key ?? 'any'

const dayMs = 86_400_000
export function startOfDay(time: number) { const date = new Date(time); date.setHours(0, 0, 0, 0); return date.getTime() }
function addDays(time: number, days: number) { const date = new Date(time); date.setDate(date.getDate() + days); return date.getTime() }
const parse = (value: string | null | undefined) => { const time = Date.parse(value ?? ''); return Number.isFinite(time) ? time : null }

export function eventTimes(event: Pick<LiveEvent, 'starts_at' | 'ends_at'>) {
  const start = parse(event.starts_at), end = parse(event.ends_at)
  return { start, end: end !== null && start !== null && end > start ? end : null }
}
export const isOngoing = (event: Pick<LiveEvent, 'starts_at' | 'ends_at'>, now: number) => {
  const { start } = eventTimes(event)
  return start !== null && start <= now
}

/** The Saturday–Sunday span that is current or next. */
export function weekendRange(now: number): [number, number] {
  const today = startOfDay(now), day = new Date(now).getDay()
  const saturday = day === 6 ? today : day === 0 ? addDays(today, -1) : addDays(today, 6 - day)
  return [Math.max(saturday, today), addDays(saturday, 2)]
}

export function matchesWhen(event: Pick<LiveEvent, 'starts_at' | 'ends_at'>, when: When, now: number) {
  if (when === 'any') return true
  const { start, end } = eventTimes(event)
  if (start === null) return false
  const [from, to] = when === 'today' ? [now, addDays(startOfDay(now), 1)]
    : when === 'week' ? [now, addDays(startOfDay(now), 7)]
    : weekendRange(now)
  const last = end ?? start
  // Something already under way counts as today and this week.
  if (start <= now) return when !== 'weekend' || last >= from
  return start < to && last >= from
}

// Search ------------------------------------------------------------------

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export function matchesSearch(event: LiveEvent, query: string) {
  const terms = fold(query).split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const text = fold([event.title, event.category, event.location_name, event.city, event.description].filter(Boolean).join(' '))
  return terms.every(term => text.includes(term))
}

// Places ------------------------------------------------------------------

const placeholderPlace = /^(tba|tbd|to be (announced|determined)|location to be announced|online|virtual)$/i
export function eventPlace(event: Pick<LiveEvent, 'location_name' | 'city'>) {
  const name = event.location_name?.trim()
  if (!name || placeholderPlace.test(name)) return event.city?.trim() || null
  return name
}

// Grouping ----------------------------------------------------------------

export type DayGroup = { key: string; label: string; detail: string | null; events: LiveEvent[] }

export function sortEvents(events: LiveEvent[], now: number) {
  return [...events].sort((a, b) => {
    const left = eventTimes(a).start, right = eventTimes(b).start
    if (left === null || right === null) return left === null ? (right === null ? a.id.localeCompare(b.id) : 1) : -1
    // Ongoing events lead, then upcoming in start order.
    const live = Number(right <= now) - Number(left <= now)
    return live || left - right || a.id.localeCompare(b.id)
  })
}

export function dayLabel(time: number, now: number): { label: string; detail: string | null } {
  const days = Math.round((startOfDay(time) - startOfDay(now)) / dayMs)
  const date = new Date(time)
  const short = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (days === 0) return { label: 'Today', detail: date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) }
  if (days === 1) return { label: 'Tomorrow', detail: date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) }
  if (days > 1 && days < 7) return { label: date.toLocaleDateString(undefined, { weekday: 'long' }), detail: short }
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return { label: date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' }), detail: null }
}

/** Started and still running past today, like weeks-long office hours or exhibits. */
export function isLongRunning(event: Pick<LiveEvent, 'starts_at' | 'ends_at'>, now: number) {
  const { start, end } = eventTimes(event)
  return start !== null && start <= now && end !== null && startOfDay(end) > startOfDay(now)
}

const groupOrder = (key: string) => key === 'now' ? 0 : key === 'ongoing' ? 2 : key === 'tba' ? 3 : 1

export function groupByDay(events: LiveEvent[], now: number): DayGroup[] {
  const groups = new Map<string, DayGroup>()
  for (const event of sortEvents(events, now)) {
    const { start } = eventTimes(event)
    const key = start === null ? 'tba' : isLongRunning(event, now) ? 'ongoing' : start <= now ? 'now' : String(startOfDay(start))
    if (!groups.has(key)) {
      const heading = key === 'tba' ? { label: 'Date to be announced', detail: null }
        : key === 'now' ? { label: 'Happening now', detail: null }
        : key === 'ongoing' ? { label: 'Ongoing', detail: 'Running for days or weeks' }
        : dayLabel(start!, now)
      groups.set(key, { key, ...heading, events: [] })
    }
    groups.get(key)!.events.push(event)
  }
  // Today's live events lead; long-running ones and undated ones follow the calendar.
  return [...groups.values()].sort((a, b) => groupOrder(a.key) - groupOrder(b.key) || Number(a.key) - Number(b.key))
}

// Formatting --------------------------------------------------------------

const clock = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** Short time for a directory row: "2:00 PM", "2:00 – 4:00 PM", "Until 4:00 PM". */
export function rowTime(event: Pick<LiveEvent, 'starts_at' | 'ends_at'>, now: number) {
  const { start, end } = eventTimes(event)
  if (start === null) return 'Time to be announced'
  if (start <= now) {
    if (end === null) return 'Started ' + clock(start)
    return startOfDay(end) === startOfDay(now) ? `Until ${clock(end)}` : `Until ${new Date(end).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  }
  if (end !== null && startOfDay(end) === startOfDay(start)) return `${clock(start)} – ${clock(end)}`
  return clock(start)
}

/** Two lines for the detail page: the day, then the hours with the time zone. */
export function detailTime(event: Pick<LiveEvent, 'starts_at' | 'ends_at'>) {
  const { start, end } = eventTimes(event)
  if (start === null) return { day: 'Date to be announced', hours: null }
  const zone = new Date(start).toLocaleTimeString(undefined, { timeZoneName: 'short' }).split(' ').at(-1)
  const longDay = (time: number) => new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  if (end !== null && startOfDay(end) !== startOfDay(start)) {
    const sameYear = new Date(start).getFullYear() === new Date(end).getFullYear()
    const shortDay = (time: number) => new Date(time).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
    // Multi-day listings often start at midnight, which says nothing useful.
    const midnight = (time: number) => time === startOfDay(time)
    return { day: `${shortDay(start)} – ${shortDay(end)}`, hours: midnight(start) ? null : `From ${clock(start)} ${zone}` }
  }
  return { day: longDay(start), hours: `${clock(start)}${end !== null ? ` – ${clock(end)}` : ''} ${zone}` }
}

export function sourceName(source: string) {
  return source.toLowerCase() === 'sbengaged' ? 'SB Engaged' : source
}
