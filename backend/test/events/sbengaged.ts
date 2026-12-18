// What SB Engaged serves, in the shape read from it on 2026-12-17, with made-up events: the
// calendar file (CRLF lines, the header, every property of an event in the order it sends them)
// and the answers of its poster query.

export interface FeedEvent {
  id: number
  title?: string
  /** `DTSTART` and `DTEND` as the calendar writes them. */
  start?: string
  end?: string | null
  location?: string
  category?: string
  description?: string
}

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '')

/** A calendar time for `date`: UTC, to the second. */
export const utc = (date: Date) => stamp(date)

/** One event of the calendar. It starts on 1 December 2026 at noon UTC unless told otherwise. */
export function vevent(event: FeedEvent) {
  const url = `https://sbengaged.stonybrook.edu/rsvp?id=${event.id}`
  return [
    'BEGIN:VEVENT',
    'DTSTAMP:20261217T060935Z',
    'LAST-MODIFIED:20261016T050515Z',
    'CREATED:20261016T050515Z',
    'SEQUENCE:2',
    'ORGANIZER;CN="Chess Club":mailto:noreply@sbengaged.stonybrook.edu',
    `CONTACT:https://sbengaged.stonybrook.edu/chess/rsvp_boot?id=${event.id}#event_host`,
    'CATEGORIES;X-CG-CATEGORY=club_acronym:CHESS',
    `CATEGORIES;X-CG-CATEGORY=event_type:${event.category ?? 'Social'}`,
    'CATEGORIES;X-CG-CATEGORY=event_tags:Games & Entertainment,Nature & Outdoor Recreation',
    `DTSTART:${event.start ?? '20261201T120000Z'}`,
    ...(event.end === null ? [] : [`DTEND:${event.end ?? '20261201T140000Z'}`]),
    `UID:${String(event.id).padStart(32, '0')}10162026_1:05:15_AM@campusgroups.com`,
    `SUMMARY;ENCODING=QUOTED-PRINTABLE:${event.title ?? `Event ${event.id}`}`,
    `LOCATION:${event.location ?? ' Sign in to download the location'}`,
    `URL:${url}`,
    `DESCRIPTION:${event.description ?? 'Bring a friend. '}\\n---\\nEvent Details: ${url}`,
    'END:VEVENT',
  ].join('\r\n')
}

/** The whole file, around the given events. */
export function calendar(events: string[]) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:CAMPUSGROUPS',
    'X-WR-CALNAME:Stony Brook University SB Engaged',
    'X-PUBLISHED-TTL:PT1H',
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}

/** A response that carries the calendar the way SB Engaged's file host does. */
export const calendarResponse = (events: FeedEvent[]) =>
  new Response(calendar(events.map(vevent)), { headers: { 'Content-Type': 'text/calendar; charset=utf-8' } })

/** The id the poster query gives and takes for an event. */
export const posterId = (externalId: string | number) => Buffer.from(`stonybrook:Event:${externalId}`).toString('base64')

/** The answer of the poster query for an event: with a poster's address, or `null` for an event without one. */
export function posterResponse(externalId: string | number, url: string | null) {
  return new Response(JSON.stringify({ data: { event: { id: posterId(externalId), photo: url === null ? null : { url } } } }), {
    headers: { 'Content-Type': 'application/graphql-response+json; charset=utf-8' },
  })
}

/** The event a poster query asks about. */
export function askedExternalId(init: RequestInit | undefined) {
  const { variables } = JSON.parse(String(init?.body)) as { variables: { id: string } }
  return Buffer.from(variables.id, 'base64').toString().replace('stonybrook:Event:', '')
}
