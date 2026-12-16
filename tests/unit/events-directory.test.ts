import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveEvent } from '../../shared/events'
import {
  detailTime, eventPlace, eventType, groupByDay, isLongRunning, loadAllEvents, matchesSearch, matchesWhen,
  parseType, parseWhen, rowTime, weekendRange,
} from '../../src/features/events/directory'

vi.mock('../../src/supabase', () => ({ supabase: null }))

// Wednesday, December 16 2026, 10:00 local time.
const now = new Date(2026, 11, 16, 10, 0).getTime()
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()
let next = 0
function event(overrides: Partial<LiveEvent> = {}): LiveEvent {
  next++
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`, title: `Event ${next}`, description: null,
    category: 'Social', starts_at: at(16, 18), ends_at: null, location_name: null, address: null, city: null,
    image_url: null, source: 'sbengaged', source_url: null, status: 'active', distance_miles: null, ...overrides,
  }
}

describe('eventType', () => {
  it('maps the source categories into a few broad types', () => {
    expect(eventType('Competition/Tournament')).toBe('sports')
    expect(eventType('Rehearsal/Practice')).toBe('arts')
    expect(eventType('Info Session/Panel')).toBe('learn')
    expect(eventType('Health Clinic/Screening')).toBe('wellness')
    expect(eventType('Drop-in/Open Space')).toBe('clubs')
    expect(eventType('  social ')).toBe('social')
  })
  it('falls back to keywords for new labels, then other', () => {
    expect(eventType('Intramural Basketball')).toBe('sports')
    expect(eventType('Film Night')).toBe('arts')
    expect(eventType('Something brand new')).toBe('other')
    expect(eventType(null)).toBe('other')
  })
  it('only accepts known type and time params from the URL', () => {
    expect(parseType('sports')).toBe('sports')
    expect(parseType('other')).toBeNull()
    expect(parseType('<script>')).toBeNull()
    expect(parseWhen('weekend')).toBe('weekend')
    expect(parseWhen('soon')).toBe('any')
  })
})

describe('time windows', () => {
  it('finds the current or next weekend', () => {
    const [from, to] = weekendRange(now)
    expect(new Date(from)).toEqual(new Date(2026, 11, 19))
    expect(new Date(to)).toEqual(new Date(2026, 11, 21))
    // On Sunday afternoon only the rest of Sunday remains.
    const [sundayFrom, sundayTo] = weekendRange(new Date(2026, 11, 20, 15).getTime())
    expect(new Date(sundayFrom)).toEqual(new Date(2026, 11, 20))
    expect(new Date(sundayTo)).toEqual(new Date(2026, 11, 21))
  })
  it('matches today, the next seven days and the weekend', () => {
    const tonight = event({ starts_at: at(16, 20) })
    const saturday = event({ starts_at: at(19, 14) })
    const nextWeek = event({ starts_at: at(24, 9) })
    const live = event({ starts_at: at(16, 9), ends_at: at(16, 11) })
    expect([tonight, saturday, nextWeek, live].map(item => matchesWhen(item, 'today', now))).toEqual([true, false, false, true])
    expect([tonight, saturday, nextWeek, live].map(item => matchesWhen(item, 'week', now))).toEqual([true, true, false, true])
    expect([tonight, saturday, nextWeek, live].map(item => matchesWhen(item, 'weekend', now))).toEqual([false, true, false, false])
    expect(matchesWhen(event({ starts_at: null }), 'today', now)).toBe(false)
    expect(matchesWhen(event({ starts_at: null }), 'any', now)).toBe(true)
  })
  it('counts a multi-day event that overlaps the weekend', () => {
    expect(matchesWhen(event({ starts_at: at(18, 9), ends_at: at(20, 17) }), 'weekend', now)).toBe(true)
  })
})

describe('groupByDay', () => {
  it('leads with what is happening now and puts long-running listings after the calendar', () => {
    const groups = groupByDay([
      event({ title: 'Office hours', starts_at: at(1, 9), ends_at: at(31, 17) }),
      event({ title: 'Friday', starts_at: at(18, 12) }),
      event({ title: 'Undated', starts_at: null }),
      event({ title: 'Tonight', starts_at: at(16, 19) }),
      event({ title: 'Live', starts_at: at(16, 9), ends_at: at(16, 12) }),
      event({ title: 'Tomorrow', starts_at: at(17, 8) }),
    ], now)
    expect(groups.map(group => group.label)).toEqual(['Happening now', 'Today', 'Tomorrow', 'Friday', 'Ongoing', 'Date to be announced'])
    expect(groups.map(group => group.events.map(item => item.title))).toEqual([['Live'], ['Tonight'], ['Tomorrow'], ['Friday'], ['Office hours'], ['Undated']])
  })
  it('sorts within a day by start time', () => {
    const [today] = groupByDay([event({ title: 'B', starts_at: at(16, 15) }), event({ title: 'A', starts_at: at(16, 11) })], now)
    expect(today.events.map(item => item.title)).toEqual(['A', 'B'])
  })
  it('tells long-running listings apart from today\'s live ones', () => {
    expect(isLongRunning(event({ starts_at: at(1, 9), ends_at: at(31, 17) }), now)).toBe(true)
    expect(isLongRunning(event({ starts_at: at(16, 9), ends_at: at(16, 17) }), now)).toBe(false)
  })
})

describe('search and places', () => {
  it('needs every word, ignoring case and accents', () => {
    const item = event({ title: 'Café Night', category: 'Social', location_name: 'Student Union', description: 'Jazz trio' })
    expect(matchesSearch(item, 'cafe union')).toBe(true)
    expect(matchesSearch(item, 'JAZZ')).toBe(true)
    expect(matchesSearch(item, 'jazz library')).toBe(false)
    expect(matchesSearch(item, '   ')).toBe(true)
  })
  it('hides placeholder locations', () => {
    expect(eventPlace({ location_name: 'TBA', city: null })).toBeNull()
    expect(eventPlace({ location_name: 'Location to be announced', city: 'Stony Brook' })).toBe('Stony Brook')
    expect(eventPlace({ location_name: ' SAC Ballroom B ', city: null })).toBe('SAC Ballroom B')
  })
})

describe('formatting', () => {
  it('writes compact row times', () => {
    expect(rowTime(event({ starts_at: at(16, 14), ends_at: at(16, 16) }), now)).toMatch(/2:00.*–.*4:00/)
    expect(rowTime(event({ starts_at: at(16, 9), ends_at: at(16, 12) }), now)).toMatch(/^Until 12:00/)
    expect(rowTime(event({ starts_at: null }), now)).toBe('Time to be announced')
  })
  it('drops a meaningless midnight start on multi-day listings', () => {
    expect(detailTime(event({ starts_at: at(1, 0), ends_at: at(31, 17) })).hours).toBeNull()
    expect(detailTime(event({ starts_at: at(16, 14), ends_at: at(16, 16) })).hours).toMatch(/2:00.*–.*4:00/)
  })
})

describe('loadAllEvents', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })
  afterEach(() => { vi.unstubAllGlobals() })
  it('reads pages until the API has no more, without duplicates', async () => {
    const first = event(), second = event()
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ events: [first], categories: [], page: 1, hasMore: true })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ events: [first, second], categories: [], page: 2, hasMore: false })))
    const result = await loadAllEvents()
    expect(result).toEqual({ events: [first, second], truncated: false })
    expect(vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), 'http://x').search)).toEqual(['?page=1&limit=50', '?page=2&limit=50'])
  })
})
