import { z } from 'zod'

// What is read from SB Engaged over the network: the calendar file of every public event and,
// one event at a time, the address of an event's poster. Nothing here touches the database.

export type Network = typeof fetch

const ORIGIN = 'https://sbengaged.stonybrook.edu'
const CALENDAR_PATH = '/ical/stonybrook/ical_stonybrook.ics'
/** SB Engaged serves the calendar itself or redirects to its file host. */
const CALENDAR_ORIGINS = [ORIGIN, 'https://static-prod-us-east-1.campusgroups.com']
const REDIRECTS = [301, 302, 303, 307, 308]
const MEBIBYTE = 1024 * 1024
const DAY_SECONDS = 24 * 60 * 60

export type SourceErrorCode =
  | 'source_rate_limited'
  | 'calendar_unavailable'
  | 'calendar_redirect_rejected'
  | 'source_response_too_large'
  | 'incomplete_calendar'
  | 'calendar_event_invalid'
  | 'empty_calendar_window'
  | 'duplicate_calendar_events'

/** Why a sync cannot use what SB Engaged served. */
export class SourceError extends Error {
  constructor(
    readonly code: SourceErrorCode,
    /** Set when SB Engaged asked to be left alone: for how long. */
    readonly cooldownSeconds: number | null = null,
    /** What exactly was wrong, for the run's log. */
    readonly reason: string | null = null,
  ) {
    super(code)
  }
}

/**
 * The seconds a `Retry-After` header asks for, given as a count or as a date: 300 when it says
 * nothing usable, and never more than a week.
 */
export function retryAfterSeconds(value: string | null, now: Date) {
  const seconds = value && /^\d+$/.test(value.trim()) ? Number(value) : value ? (Date.parse(value) - now.getTime()) / 1000 : Number.NaN
  return Number.isFinite(seconds) ? Math.min(7 * DAY_SECONDS, Math.max(1, Math.ceil(seconds))) : 300
}

/** The response's text, given up on once it is longer than `limit` bytes. */
async function readBounded(response: Response, limit: number) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new SourceError('source_response_too_large')
  }
  if (!response.body) return ''
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new SourceError('source_response_too_large')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

/** Where a redirect of the calendar leads, when that is a place the calendar may be read from. */
function calendarRedirect(location: string | null, from: string) {
  const next = location && URL.canParse(location, from) ? new URL(location, from) : null
  const allowed = next && CALENDAR_ORIGINS.includes(next.origin) && next.pathname === CALENDAR_PATH && !next.username && !next.password && !next.search
  return allowed ? next.href : null
}

/**
 * The text of SB Engaged's calendar file. Throws a `SourceError` when it does not serve a whole
 * calendar; one that asks to be left alone carries for how long.
 */
export async function fetchCalendar(network: Network, now: Date) {
  const signal = AbortSignal.timeout(30_000)
  try {
    let url = `${ORIGIN}${CALENDAR_PATH}`
    let response = await network(url, { signal, redirect: 'manual' })
    for (let redirects = 0; REDIRECTS.includes(response.status); redirects++) {
      await response.body?.cancel()
      const next = redirects < 2 ? calendarRedirect(response.headers.get('location'), url) : null
      if (!next) throw new SourceError('calendar_redirect_rejected')
      url = next
      response = await network(url, { signal, redirect: 'manual' })
    }
    if (response.status === 429 || response.status === 403) {
      await response.body?.cancel()
      const asked = retryAfterSeconds(response.headers.get('retry-after'), now)
      throw new SourceError('source_rate_limited', Math.max(response.status === 403 ? 3600 : 300, asked))
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new SourceError('calendar_unavailable')
    }
    const text = await readBounded(response, 16 * MEBIBYTE)
    const count = (line: RegExp) => text.match(line)?.length ?? 0
    const whole = text.trimStart().startsWith('BEGIN:VCALENDAR') && text.trimEnd().endsWith('END:VCALENDAR')
      && count(/^BEGIN:VEVENT\r?$/gm) === count(/^END:VEVENT\r?$/gm)
    if (!whole) throw new SourceError('incomplete_calendar')
    return text
  } catch (error) {
    // Anything else is the request itself failing: no connection, or no answer in time.
    throw error instanceof SourceError ? error : new SourceError('calendar_unavailable')
  }
}

/**
 * What SB Engaged says of one event's poster. `photo`: it has one, at `imageUrl`. `no_photo`: it
 * has none. `unavailable`: SB Engaged no longer shows the event. `rate_limited`: it asks to be
 * left alone for `cooldownSeconds`. `failed`: no usable answer. `httpStatus` is null when no
 * response arrived.
 */
export type PhotoAnswer = { httpStatus: number | null } & (
  | { outcome: 'photo', imageUrl: string }
  | { outcome: 'no_photo' | 'unavailable' | 'failed' }
  | { outcome: 'rate_limited', cooldownSeconds: number }
)

const PosterSchema = z.object({
  errors: z.array(z.object({ extensions: z.object({ code: z.string().optional() }).optional() })).optional(),
  data: z.object({
    event: z.object({ id: z.string(), photo: z.object({ url: z.unknown() }).nullable().optional() }).nullable().optional(),
  }).nullable().optional(),
})

/** An image address that is safe to hand to a browser: absolute http(s) without credentials. */
export function validImageUrl(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  const base = text.startsWith('/') ? ORIGIN : undefined
  if (!URL.canParse(text, base)) return null
  const url = new URL(text, base)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
}

/** Asks SB Engaged, in one request, for the poster of the event it knows as `externalId`. */
export async function fetchPhoto(externalId: string, network: Network, now: Date): Promise<PhotoAnswer> {
  let httpStatus: number | null = null
  try {
    const id = Buffer.from(`stonybrook:Event:${externalId}`).toString('base64')
    const response = await network(`${ORIGIN}/api/v2/graphql`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'query EventPoster($id: ID!) { event(id: $id) { id photo { url } } }', variables: { id } }),
    })
    httpStatus = response.status
    const asked = retryAfterSeconds(response.headers.get('retry-after'), now)
    if (httpStatus === 429 || httpStatus === 403) {
      await response.body?.cancel()
      return { outcome: 'rate_limited', httpStatus, cooldownSeconds: httpStatus === 403 ? Math.max(3600, asked) : asked }
    }
    if (!response.ok) {
      await response.body?.cancel()
      return { outcome: 'failed', httpStatus }
    }
    const { errors = [], data } = PosterSchema.parse(JSON.parse(await readBounded(response, 2 * MEBIBYTE)))
    const codes = errors.map(error => error.extensions?.code)
    if (codes.includes('RATE_LIMITED') || codes.includes('TOO_MANY_REQUESTS')) return { outcome: 'rate_limited', httpStatus, cooldownSeconds: asked }
    if (codes.includes('EVENT_NOT_AVAILABLE')) return { outcome: 'unavailable', httpStatus }
    const event = data?.event
    if (errors.length || !event || event.id !== id || event.photo === undefined) return { outcome: 'failed', httpStatus }
    if (event.photo === null) return { outcome: 'no_photo', httpStatus }
    const imageUrl = validImageUrl(event.photo.url)
    return imageUrl ? { outcome: 'photo', httpStatus, imageUrl } : { outcome: 'failed', httpStatus }
  } catch {
    // No connection, no answer in time, or an answer that is not what the query asks for.
    return { outcome: 'failed', httpStatus }
  }
}
