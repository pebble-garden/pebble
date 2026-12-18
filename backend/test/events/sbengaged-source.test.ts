import { describe, expect, it, vi } from 'vitest'
import { fetchCalendar, fetchPhoto, retryAfterSeconds, SourceError, type Network } from '../../src/events/sbengaged-source.js'
import { calendar, posterId, posterResponse, vevent } from './sbengaged.js'

const now = new Date('2026-11-16T12:00:00.000Z')
const FEED = 'https://sbengaged.stonybrook.edu/ical/stonybrook/ical_stonybrook.ics'
const FILE_HOST = 'https://static-prod-us-east-1.campusgroups.com:443/ical/stonybrook/ical_stonybrook.ics'

const network = () => vi.fn<Network>()
const redirect = (location: string, status = 302) => new Response('', { status, headers: { location } })
const whole = () => new Response(calendar([vevent({ id: 1 })]))
const urls = (fetched: ReturnType<typeof network>) => fetched.mock.calls.map(call => String(call[0]))

/** The code and cooldown of the `SourceError` that reading the calendar ends in. */
async function failure(fetched: Network) {
  const error = await fetchCalendar(fetched, now).catch((thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(SourceError)
  const { code, cooldownSeconds } = error as SourceError
  return { code, cooldownSeconds }
}

describe('retryAfterSeconds', () => {
  it('reads a count of seconds or a date, and falls back to five minutes', () => {
    expect(retryAfterSeconds('7200', now)).toBe(7200)
    expect(retryAfterSeconds(' 90 ', now)).toBe(90)
    expect(retryAfterSeconds('Mon, 16 Nov 2026 12:15:00 GMT', now)).toBe(900)
    expect(retryAfterSeconds(null, now)).toBe(300)
    expect(retryAfterSeconds('', now)).toBe(300)
    expect(retryAfterSeconds('soon', now)).toBe(300)
  })

  it('asks for at least a second and at most a week', () => {
    expect(retryAfterSeconds('0', now)).toBe(1)
    expect(retryAfterSeconds('Mon, 16 Nov 2026 11:00:00 GMT', now)).toBe(1)
    expect(retryAfterSeconds('99999999999', now)).toBe(7 * 24 * 60 * 60)
  })
})

describe('fetchCalendar', () => {
  it('reads the calendar in one request that follows no redirect by itself', async () => {
    const fetched = network().mockResolvedValue(whole())

    expect(await fetchCalendar(fetched, now)).toBe(calendar([vevent({ id: 1 })]))
    expect(urls(fetched)).toEqual([FEED])
    expect(fetched.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })
  })

  it('follows SB Engaged to its file host', async () => {
    const fetched = network().mockResolvedValueOnce(redirect(FILE_HOST)).mockResolvedValueOnce(whole())

    expect(await fetchCalendar(fetched, now)).toContain('BEGIN:VEVENT')
    expect(urls(fetched)).toEqual([FEED, 'https://static-prod-us-east-1.campusgroups.com/ical/stonybrook/ical_stonybrook.ics'])
  })

  it('follows two redirects and no third', async () => {
    const twice = network().mockResolvedValueOnce(redirect(FILE_HOST, 301)).mockResolvedValueOnce(redirect(FEED, 307)).mockResolvedValueOnce(whole())
    expect(await fetchCalendar(twice, now)).toContain('BEGIN:VEVENT')
    expect(twice).toHaveBeenCalledTimes(3)

    const thrice = network().mockImplementation(async () => redirect(FILE_HOST))
    expect(await failure(thrice)).toEqual({ code: 'calendar_redirect_rejected', cooldownSeconds: null })
    expect(thrice).toHaveBeenCalledTimes(3)
  })

  it('refuses a redirect that leads anywhere else, without going there', async () => {
    for (const location of [
      'https://other.test/ical/stonybrook/ical_stonybrook.ics',
      'http://sbengaged.stonybrook.edu/ical/stonybrook/ical_stonybrook.ics',
      'https://sbengaged.stonybrook.edu/ical/other/ical_other.ics',
      `${FEED}?token=1`,
      'https://user:secret@sbengaged.stonybrook.edu/ical/stonybrook/ical_stonybrook.ics',
      'https://[',
      '',
    ]) {
      const fetched = network().mockResolvedValueOnce(redirect(location)).mockResolvedValueOnce(whole())
      expect(await failure(fetched)).toEqual({ code: 'calendar_redirect_rejected', cooldownSeconds: null })
      expect(fetched).toHaveBeenCalledTimes(1)
    }
  })

  it('reports how long SB Engaged asks to be left alone', async () => {
    const limited = (status: number, retryAfter?: string) => network().mockResolvedValue(new Response('', { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} }))

    expect(await failure(limited(429, '7200'))).toEqual({ code: 'source_rate_limited', cooldownSeconds: 7200 })
    expect(await failure(limited(429, '20'))).toEqual({ code: 'source_rate_limited', cooldownSeconds: 300 })
    expect(await failure(limited(429))).toEqual({ code: 'source_rate_limited', cooldownSeconds: 300 })
    expect(await failure(limited(403))).toEqual({ code: 'source_rate_limited', cooldownSeconds: 3600 })
    expect(await failure(limited(403, '7200'))).toEqual({ code: 'source_rate_limited', cooldownSeconds: 7200 })
  })

  it('takes any other failure of the request as the calendar being unavailable', async () => {
    expect(await failure(network().mockResolvedValue(new Response('', { status: 500 })))).toEqual({ code: 'calendar_unavailable', cooldownSeconds: null })
    expect(await failure(network().mockResolvedValue(new Response('', { status: 404 })))).toEqual({ code: 'calendar_unavailable', cooldownSeconds: null })
    expect(await failure(network().mockRejectedValue(new TypeError('fetch failed')))).toEqual({ code: 'calendar_unavailable', cooldownSeconds: null })
  })

  it('refuses a file that is not a whole calendar', async () => {
    const complete = calendar([vevent({ id: 1 }), vevent({ id: 2 })])
    for (const body of [
      complete.slice(0, complete.lastIndexOf('END:VCALENDAR')),
      complete.replace('END:VEVENT\r\nEND:VCALENDAR', 'END:VCALENDAR'),
      '<!doctype html><title>Sign in</title>',
      '',
    ]) {
      expect(await failure(network().mockResolvedValue(new Response(body)))).toEqual({ code: 'incomplete_calendar', cooldownSeconds: null })
    }
  })

  it('gives up on a file larger than sixteen mebibytes', async () => {
    const declared = new Response('BEGIN:VCALENDAR', { headers: { 'content-length': String(16 * 1024 * 1024 + 1) } })
    expect(await failure(network().mockResolvedValue(declared))).toEqual({ code: 'source_response_too_large', cooldownSeconds: null })

    const mebibyte = new Uint8Array(1024 * 1024).fill(32)
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1
        controller.enqueue(mebibyte)
      },
    })
    expect(await failure(network().mockResolvedValue(new Response(endless)))).toEqual({ code: 'source_response_too_large', cooldownSeconds: null })
    expect(sent).toBeLessThan(20)
  })
})

describe('fetchPhoto', () => {
  const graphql = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init)

  it('asks for one event in one request and reads the address of its poster', async () => {
    const poster = 'https://sbengaged.stonybrook.edu/upload/stonybrook/2026/image_upload_642125_poster.png'
    const fetched = network().mockResolvedValue(posterResponse(390834, poster))

    expect(await fetchPhoto('390834', fetched, now)).toEqual({ outcome: 'photo', httpStatus: 200, imageUrl: poster })
    expect(fetched).toHaveBeenCalledTimes(1)
    const [url, init] = fetched.mock.calls[0]!
    expect(url).toBe('https://sbengaged.stonybrook.edu/api/v2/graphql')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(String(init!.body))).toEqual({
      query: 'query EventPoster($id: ID!) { event(id: $id) { id photo { url } } }',
      variables: { id: 'c3Rvbnlicm9vazpFdmVudDozOTA4MzQ=' },
    })
  })

  it('tells an event without a poster from one SB Engaged no longer shows', async () => {
    const fetched = network()
      .mockResolvedValueOnce(posterResponse(123, null))
      .mockResolvedValueOnce(graphql({ errors: [{ message: 'Gone', extensions: { code: 'EVENT_NOT_AVAILABLE' } }], data: { event: null } }))

    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'no_photo', httpStatus: 200 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'unavailable', httpStatus: 200 })
  })

  it('reports how long SB Engaged asks to be left alone', async () => {
    const fetched = network()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '7200' } }))
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(new Response('', { status: 403, headers: { 'retry-after': '7200' } }))
      .mockResolvedValueOnce(graphql({ errors: [{ extensions: { code: 'RATE_LIMITED' } }] }, { headers: { 'retry-after': '900' } }))
      .mockResolvedValueOnce(graphql({ errors: [{ extensions: { code: 'TOO_MANY_REQUESTS' } }] }))

    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 429, cooldownSeconds: 7200 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 429, cooldownSeconds: 300 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 403, cooldownSeconds: 3600 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 403, cooldownSeconds: 7200 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 200, cooldownSeconds: 900 })
    expect(await fetchPhoto('123', fetched, now)).toEqual({ outcome: 'rate_limited', httpStatus: 200, cooldownSeconds: 300 })
  })

  it('accepts only an http or https address without credentials for a poster', async () => {
    const answer = async (url: unknown) => fetchPhoto('123', network().mockResolvedValue(graphql({ data: { event: { id: posterId(123), photo: { url } } } })), now)

    expect(await answer('/upload/stonybrook/poster.png')).toMatchObject({ outcome: 'photo', imageUrl: 'https://sbengaged.stonybrook.edu/upload/stonybrook/poster.png' })
    expect(await answer(' http://images.example.test/poster.png ')).toMatchObject({ outcome: 'photo', imageUrl: 'http://images.example.test/poster.png' })
    for (const url of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://user:secret@images.example.test/poster.png', 'poster.png', '', null, 7]) {
      expect(await answer(url)).toEqual({ outcome: 'failed', httpStatus: 200 })
    }
  })

  it('takes anything else as a failed lookup', async () => {
    const id = posterId(123)
    for (const response of [
      new Response('', { status: 500 }),
      new Response('<html>', { status: 200 }),
      graphql({ data: { event: { id: posterId(124), photo: null } } }),
      graphql({ data: { event: { id } } }),
      graphql({ data: { event: null } }),
      graphql({ data: null }),
      graphql({ errors: [{ message: 'Internal error' }], data: { event: { id, photo: null } } }),
      graphql({ errors: ['broken'] }),
      new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }),
    ]) {
      expect(await fetchPhoto('123', network().mockResolvedValue(response), now)).toEqual({ outcome: 'failed', httpStatus: response.status })
    }
    expect(await fetchPhoto('123', network().mockRejectedValue(new TypeError('fetch failed')), now)).toEqual({ outcome: 'failed', httpStatus: null })
  })
})
