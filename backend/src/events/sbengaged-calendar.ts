// SB Engaged publishes every public campus event in one iCalendar file. This reads that file
// and turns each of its events into what the `events` table stores.

/** One VEVENT of the calendar, as far as the directory uses it. Instants are ISO strings in UTC. */
export interface CalendarEvent {
  summary?: string
  description?: string
  startsAt?: string
  endsAt?: string
  location?: string
  eventType?: string
  url?: string
}

/** What SB Engaged says of one event: the columns a sync writes. */
export interface SourceEvent {
  externalId: string
  title: string
  description: string | null
  category: string | null
  startsAt: Date
  endsAt: Date | null
  locationName: string | null
  sourceUrl: string
}

export type NormalizedEvent =
  | { success: true, event: SourceEvent }
  | { success: false, reason: 'missing_event_id' | 'missing_event_name' | 'missing_start_time' }

type Properties = Map<string, string[]>

const QUOTED_PRINTABLE = '__QP__'
const EVENT_TYPE = 'event_type:'

const unfold = (value: string) => value.replace(/\r?\n[ \t]/g, '')

/** Turns each run of `=XX` bytes into the UTF-8 text it spells. A run that holds a control character stays as it is. */
function decodeQuotedPrintable(value: string) {
  return value
    .replace(/=\r?\n/g, '')
    .replace(/(?:=[0-9A-F]{2})+/gi, run => {
      const bytes = run.slice(1).split('=').map(hex => Number.parseInt(hex, 16))
      return bytes.some(byte => byte < 32) ? run : Buffer.from(bytes).toString('utf8')
    })
}

function decodeText(value: string) {
  const decoded = value.startsWith(QUOTED_PRINTABLE) ? decodeQuotedPrintable(value.slice(QUOTED_PRINTABLE.length)) : value
  return decoded
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim()
}

/** A time is read only when the calendar gives it in UTC; local and all-day times are not. */
function parseDateTime(value: string | undefined) {
  if (!value || !/^\d{8}T\d{6}Z$/.test(value)) return undefined
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`
  return Number.isNaN(Date.parse(iso)) ? undefined : new Date(iso).toISOString()
}

function addProperty(properties: Properties, line: string) {
  const separator = line.indexOf(':')
  if (separator < 1) return
  const nameAndParameters = line.slice(0, separator)
  const name = nameAndParameters.split(';', 1)[0]?.toUpperCase()
  if (!name) return
  const rawValue = line.slice(separator + 1)
  const encodedValue = /ENCODING=QUOTED-PRINTABLE/i.test(nameAndParameters) ? `${QUOTED_PRINTABLE}${rawValue}` : rawValue
  // An event has several CATEGORIES lines; the one that says what kind of event it is carries this parameter.
  const value = name === 'CATEGORIES' && /X-CG-CATEGORY=event_type/i.test(nameAndParameters) ? `${EVENT_TYPE}${encodedValue}` : encodedValue
  properties.set(name, [...(properties.get(name) ?? []), value])
}

const text = (properties: Properties, name: string) => {
  const value = properties.get(name)?.[0]
  return value ? decodeText(value) : undefined
}

/** The description without the link to the event's own page that SB Engaged appends to it. */
function description(properties: Properties) {
  return text(properties, 'DESCRIPTION')?.replace(/\n---\nEvent Details:\s*https?:\/\/\S+\s*$/i, '').trim() || undefined
}

function toEvent(properties: Properties): CalendarEvent {
  const eventType = properties.get('CATEGORIES')?.find(value => value.startsWith(EVENT_TYPE))?.slice(EVENT_TYPE.length)
  return {
    summary: text(properties, 'SUMMARY'),
    description: description(properties),
    startsAt: parseDateTime(properties.get('DTSTART')?.[0]),
    endsAt: parseDateTime(properties.get('DTEND')?.[0]),
    location: text(properties, 'LOCATION'),
    eventType: eventType ? decodeText(eventType) : undefined,
    url: text(properties, 'URL'),
  }
}

/** Every event of an iCalendar file, in the file's order. */
export function parseCalendar(input: string) {
  const events: CalendarEvent[] = []
  let properties: Properties | null = null
  for (const line of unfold(input).split(/\r?\n/)) {
    if (line === 'BEGIN:VEVENT') {
      properties = new Map()
    } else if (line === 'END:VEVENT') {
      if (properties) events.push(toEvent(properties))
      properties = null
    } else if (properties) {
      addProperty(properties, line)
    }
  }
  return events
}

/** The events that start before `endsAt` and are not over by `startsAt`, soonest first. */
export function selectWindow(events: CalendarEvent[], startsAt: Date, endsAt: Date) {
  const [from, until] = [startsAt.toISOString(), endsAt.toISOString()]
  return events
    .filter(event => event.startsAt && event.startsAt < until && (event.endsAt ?? event.startsAt) >= from)
    .sort((left, right) => (left.startsAt ?? '').localeCompare(right.startsAt ?? ''))
}

const clean = (value: string | undefined) => value?.trim() || null

/** SB Engaged shows these in place of a location that only people signed in to it may see. */
const withheldLocation = /sign in to (download|display) the location|private location|register to receive location details/i

/** The event's id at SB Engaged, taken from the link to its page, and that page's canonical address. */
function identity(value: string | undefined) {
  const raw = clean(value)
  if (!raw || !URL.canParse(raw, 'https://sbengaged.stonybrook.edu')) return null
  const id = new URL(raw, 'https://sbengaged.stonybrook.edu').searchParams.get('id')
  return id && /^\d+$/.test(id) ? { externalId: id, sourceUrl: `https://sbengaged.stonybrook.edu/rsvp?id=${id}` } : null
}

/** What to store of a calendar event, or why it cannot be stored. */
export function normalizeEvent(event: CalendarEvent): NormalizedEvent {
  const source = identity(event.url)
  if (!source) return { success: false, reason: 'missing_event_id' }
  const title = clean(event.summary)
  if (!title) return { success: false, reason: 'missing_event_name' }
  const startsAt = clean(event.startsAt)
  if (!startsAt || Number.isNaN(Date.parse(startsAt))) return { success: false, reason: 'missing_start_time' }
  const endsAt = clean(event.endsAt)
  const location = clean(event.location)
  return {
    success: true,
    event: {
      ...source,
      title,
      description: clean(event.description),
      category: clean(event.eventType),
      startsAt: new Date(startsAt),
      // An end before the start is a mistake at the source; the event is kept without one.
      endsAt: endsAt && Date.parse(endsAt) >= Date.parse(startsAt) ? new Date(endsAt) : null,
      locationName: location && !withheldLocation.test(location) ? location : null,
    },
  }
}
