import { describe, expect, it } from 'vitest'
import { EventSchema, EventsPageSchema, type LiveEvent } from '../../../shared/events.js'
import { events } from '../../src/events/schema.js'
import { rateLimits } from '../../src/http/schema.js'
import { CAMPUS, milesNorth } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness({ TRUST_PROXY_HOPS: '1' })

const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000)
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let nextExternalId = 0
/** An event starting tomorrow unless told otherwise. */
async function event(values: Partial<typeof events.$inferInsert> = {}) {
  const [row] = await h.db.insert(events).values({ title: 'Event', source: 'test', externalId: String(++nextExternalId), startsAt: inHours(24), ...values }).returning()
  return row!
}

const list = (query = '') => h.request('GET', `/api/events${query}`)
const titles = (body: { items: LiveEvent[] }) => body.items.map(item => item.title)

describe('GET /api/events', () => {
  it('lists, to anyone, the events that are on or still to come', async () => {
    await event({ title: 'Upcoming' })
    await event({ title: 'Rescheduled', status: 'rescheduled' })
    await event({ title: 'Ongoing', startsAt: inHours(-1), endsAt: inHours(1) })
    await event({ title: 'Ended', startsAt: inHours(-2), endsAt: inHours(-1) })
    await event({ title: 'Started, no end', startsAt: inHours(-1) })
    await event({ title: 'Undated', startsAt: null })
    for (const status of ['cancelled', 'inactive', 'postponed', 'offsale'] as const) await event({ title: status, status })

    const listed = await list()
    expect(listed.status).toBe(200)
    expect(titles(listed.body).sort()).toEqual(['Ongoing', 'Rescheduled', 'Upcoming'])
  })

  it('answers with the public fields of an event and nothing else', async () => {
    const stored = await event({
      title: 'Jazz night', description: 'Bring a friend.', category: 'Music', endsAt: inHours(26), locationName: 'Staller Center', address: '100 Nicolls Rd',
      city: 'Stony Brook', location: CAMPUS, imageUrl: 'https://images.example.test/jazz.png', sourceUrl: 'https://source.example.test/jazz',
    })
    const listed = await list()
    expect(EventsPageSchema.parse(listed.body)).toEqual(listed.body)
    expect(listed.body.items).toEqual([{
      id: stored.id, title: 'Jazz night', description: 'Bring a friend.', category: 'Music', startsAt: stored.startsAt!.toISOString(), endsAt: stored.endsAt!.toISOString(),
      locationName: 'Staller Center', address: '100 Nicolls Rd', city: 'Stony Brook', imageUrl: 'https://images.example.test/jazz.png',
      source: 'test', sourceUrl: 'https://source.example.test/jazz', status: 'active', distanceMiles: null,
    }])
  })

  it('puts what is still to come first, by start and then by id, and what has started after it', async () => {
    await event({ id: uuid(5), title: 'Started first', startsAt: inHours(-3), endsAt: inHours(3) })
    await event({ id: uuid(1), title: 'Later', startsAt: inHours(48) })
    await event({ id: uuid(4), title: 'Started second', startsAt: inHours(-2), endsAt: inHours(3) })
    const sameStart = inHours(24)
    await event({ id: uuid(3), title: 'Sooner, greater id', startsAt: sameStart })
    await event({ id: uuid(2), title: 'Sooner, smaller id', startsAt: sameStart })
    await event({ id: uuid(6), title: 'No start, ends later', startsAt: null, endsAt: inHours(3) })

    expect(titles((await list()).body)).toEqual(['Sooner, smaller id', 'Sooner, greater id', 'Later', 'Started first', 'Started second', 'No start, ends later'])
  })

  it('filters by one category, matched exactly', async () => {
    await event({ title: 'Concert', category: 'Music' })
    await event({ title: 'Lowercase', category: 'music' })
    await event({ title: 'Lecture', category: 'Lecture & Discussion' })
    await event({ title: 'Uncategorized' })

    expect(titles((await list('?category=Music')).body)).toEqual(['Concert'])
    expect(titles((await list(`?category=${encodeURIComponent('Lecture & Discussion')}`)).body)).toEqual(['Lecture'])
    expect(titles((await list('?category=Theatre')).body)).toEqual([])
  })

  it('combines public search terms literally across fields and any selected category', async () => {
    await event({ title: 'Jazz night', category: 'Music', locationName: 'Student Union', description: '100% unplugged' })
    await event({ title: 'Jazz workshop', category: 'Arts', locationName: 'Union', description: '100 percent unplugged' })
    await event({ title: 'Jazz games', category: 'Games', locationName: 'Union' })
    await event({ title: 'Jazz morning', category: 'Music', locationName: 'Library' })
    await event({ title: 'Cancelled jazz', category: 'Music', locationName: 'Union', status: 'cancelled' })

    const query = '?category=Arts&category=Music&q=Union++JAZZ&includeTotal=true&limit=1'
    const first = EventsPageSchema.parse((await list(query)).body)
    expect(first.total).toBe(2)
    expect(first.categories).toEqual(['Arts', 'Games', 'Music'])
    expect(first.nextCursor).toBeTruthy()
    const second = EventsPageSchema.parse((await list(query + '&cursor=' + first.nextCursor)).body)
    expect(second.total).toBe(2)
    expect(second.nextCursor).toBeNull()
    expect([...titles(first), ...titles(second)].sort()).toEqual(['Jazz night', 'Jazz workshop'])
    expect(titles((await list('?q=music+unplugged+%25')).body)).toEqual(['Jazz night'])
    expect((await list('?q=_&includeTotal=true')).body).toMatchObject({ items: [], total: 0 })
    expect((await list('?q=jazz')).body).not.toHaveProperty('total')
  })

  it('uses campus start dates and day names across the spring clock change', async () => {
    for (const [title, time] of [
      ['Saturday', '2099-03-08T04:59:59.999Z'],
      ['Midnight', '2099-03-08T05:00:00Z'],
      ['Evening', '2099-03-09T03:59:59.999Z'],
      ['Next day', '2099-03-09T04:00:00Z'],
    ] as const) await event({ title, startsAt: new Date(time) })
    await event({ title: 'Unknown start', startsAt: null, endsAt: inHours(24) })
    const day = await list('?startDate=2099-03-08&endDate=2099-03-08&includeTotal=true')
    expect(day.body.total).toBe(2)
    expect(titles(day.body)).toEqual(['Midnight', 'Evening'])
    expect(titles((await list('?q=sunday+March')).body)).toEqual(['Midnight', 'Evening'])
    expect(titles((await list('?startDate=2099-03-09')).body)).toEqual(['Next day'])
    expect(titles((await list('?endDate=2099-03-07')).body)).toEqual(['Saturday'])
  })

  it('rejects invalid dates, excessive search terms and malformed filters', async () => {
    for (const params of ['startDate=2099-02-29', 'endDate=0000-01-01', 'startDate=2099-03-02&endDate=2099-03-01',
      'q=%00', 'q=++', 'q=' + 'a'.repeat(121), 'q=' + 'word+'.repeat(13), 'category=Music&category=',
      'category=Arts' + '&category=Music'.repeat(20), 'includeTotal=maybe']) {
      expect((await list('?' + params)).status, params).toBe(400)
    }
  })

  it('names every category that has an event to show, whatever the filter', async () => {
    await event({ category: 'Music' })
    await event({ category: 'Music' })
    await event({ category: 'Arts' })
    await event({ category: '  ' })
    await event({ category: null })
    await event({ category: 'Over', startsAt: inHours(-2), endsAt: inHours(-1) })
    await event({ category: 'Called off', status: 'cancelled' })

    expect((await list()).body.categories).toEqual(['Arts', 'Music'])
    expect((await list('?category=Arts')).body.categories).toEqual(['Arts', 'Music'])
  })

  it('pages through the directory without repeating or skipping an event', async () => {
    for (let n = 1; n <= 5; n++) await event({ title: `Upcoming ${n}`, startsAt: inHours(n) })
    await event({ title: 'Ongoing', startsAt: inHours(-1), endsAt: inHours(1) })
    await event({ title: 'No start', startsAt: null, endsAt: inHours(1) })

    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const page = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
      expect(page.status).toBe(200)
      expect(page.body.items.length).toBeLessThanOrEqual(2)
      seen.push(...titles(page.body))
      cursor = page.body.nextCursor
      pages++
    } while (cursor)
    expect(pages).toBe(4)
    expect(seen).toEqual(['Upcoming 1', 'Upcoming 2', 'Upcoming 3', 'Upcoming 4', 'Upcoming 5', 'Ongoing', 'No start'])
  })

  it('keeps the category while paging', async () => {
    for (let n = 1; n <= 3; n++) await event({ title: `Music ${n}`, category: 'Music', startsAt: inHours(n) })
    await event({ title: 'Art', category: 'Arts', startsAt: inHours(2) })

    const first = await list('?category=Music&limit=2')
    expect(titles(first.body)).toEqual(['Music 1', 'Music 2'])
    const second = await list(`?category=Music&limit=2&cursor=${first.body.nextCursor}`)
    expect(titles(second.body)).toEqual(['Music 3'])
    expect(second.body.nextCursor).toBeNull()
  })

  it('gives each event its distance from a position, when both are known', async () => {
    await event({ title: 'Near', location: milesNorth(CAMPUS, 3), startsAt: inHours(1) })
    await event({ title: 'Nowhere', startsAt: inHours(2) })

    const near = await list(`?latitude=${CAMPUS.latitude}&longitude=${CAMPUS.longitude}`)
    expect(near.body.items.map((item: LiveEvent) => [item.title, item.distanceMiles])).toEqual([['Near', 3], ['Nowhere', null]])
    expect((await list()).body.items.map((item: LiveEvent) => item.distanceMiles)).toEqual([null, null])
  })

  it('refuses a query it cannot read', async () => {
    for (const query of ['?latitude=40.9', '?longitude=-73.1', '?latitude=91&longitude=0', '?latitude=0&longitude=181', '?limit=0', '?limit=101', '?category=', `?category=${'x'.repeat(81)}`]) {
      const refused = await list(query)
      expect([query, refused.status, refused.body.error.code]).toEqual([query, 400, 'invalid_request'])
    }
    const badCursor = await list('?cursor=not-a-cursor')
    expect([badCursor.status, badCursor.body.error.code]).toEqual([400, 'invalid_cursor'])
  })

  it('allows an address 100 lists in 15 minutes', async () => {
    const from = (address: string) => h.request('GET', '/api/events', { headers: { 'X-Forwarded-For': address } })
    await h.db.insert(rateLimits).values({ key: 'events.list:203.0.113.7', windowStart: new Date(), count: 99 })

    expect((await from('203.0.113.7')).status).toBe(200)
    const refused = await from('203.0.113.7')
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await from('203.0.113.8')).status).toBe(200)
  })
})

describe('GET /api/events/:eventId', () => {
  it('shows one event to anyone', async () => {
    const stored = await event({ title: 'Jazz night', location: CAMPUS })
    const shown = await h.request('GET', `/api/events/${stored.id}`)
    expect(shown.status).toBe(200)
    expect(EventSchema.parse(shown.body)).toEqual(shown.body)
    expect(shown.body).toMatchObject({ id: stored.id, title: 'Jazz night', status: 'active', distanceMiles: null })
    expect(shown.body).not.toHaveProperty('location')
  })

  it('reads the id whatever its case', async () => {
    const stored = await event()
    expect((await h.request('GET', `/api/events/${stored.id.toUpperCase()}`)).body.id).toBe(stored.id)
  })

  it('shows an event that has started until it ends', async () => {
    const ongoing = await event({ startsAt: inHours(-1), endsAt: inHours(1) })
    expect((await h.request('GET', `/api/events/${ongoing.id}`)).status).toBe(200)
  })

  it('answers 404 for an event that is over, called off or unknown', async () => {
    const gone = [
      await event({ startsAt: inHours(-2), endsAt: inHours(-1) }),
      await event({ startsAt: inHours(-1) }),
      await event({ status: 'cancelled' }),
      await event({ status: 'inactive' }),
      { id: crypto.randomUUID() },
    ]
    for (const { id } of gone) {
      const missing = await h.request('GET', `/api/events/${id}`)
      expect(missing.status).toBe(404)
      expect(missing.body.error).toEqual({ code: 'not_found', message: 'This event is no longer available.' })
    }
  })

  it('refuses an id that is not one', async () => {
    const refused = await h.request('GET', '/api/events/123')
    expect([refused.status, refused.body.error.code]).toEqual([400, 'invalid_request'])
  })

  it('allows an address 600 reads in 15 minutes, counted apart from lists', async () => {
    const stored = await event()
    const from = (path: string) => h.request('GET', path, { headers: { 'X-Forwarded-For': '203.0.113.7' } })
    await h.db.insert(rateLimits).values({ key: 'events.detail:203.0.113.7', windowStart: new Date(), count: 599 })

    expect((await from(`/api/events/${stored.id}`)).status).toBe(200)
    expect((await from(`/api/events/${stored.id}`)).status).toBe(429)
    expect((await from('/api/events')).status).toBe(200)
  })
})
