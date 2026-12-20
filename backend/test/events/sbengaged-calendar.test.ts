import { describe, expect, it } from 'vitest'
import { normalizeEvent, parseCalendar, selectWindow } from '../../src/events/sbengaged-calendar.js'
import { calendar, vevent } from './sbengaged.js'

const lines = (...text: string[]) => text.join('\r\n')

describe('parseCalendar', () => {
  it('reads an event the way SB Engaged writes it, and nothing about who runs it', () => {
    const events = parseCalendar(calendar([vevent({ id: 12345, title: 'Chess night', category: 'Social', description: 'Bring a board. ' })]))

    expect(events).toEqual([{
      summary: 'Chess night',
      description: 'Bring a board.',
      startsAt: '2026-12-01T12:00:00.000Z',
      endsAt: '2026-12-01T14:00:00.000Z',
      location: 'Sign in to download the location',
      eventType: 'Social',
      url: 'https://sbengaged.stonybrook.edu/rsvp?id=12345',
    }])
  })

  it('reads every event of the file, in its order', () => {
    const events = parseCalendar(calendar([vevent({ id: 2 }), vevent({ id: 1 }), vevent({ id: 3 })]))
    expect(events.map(event => event.summary)).toEqual(['Event 2', 'Event 1', 'Event 3'])
  })

  it('unfolds lines, decodes quoted-printable as UTF-8 and unescapes text', () => {
    const [event] = parseCalendar(lines(
      'BEGIN:VEVENT',
      'SUMMARY;ENCODING=QUOTED-PRINTABLE:Men=E2=80=99s=20Volleyball 🏐 Practice',
      'DTSTART:20261201T120000Z',
      'DESCRIPTION:This is a long descrip',
      ' tion\\, with a comma\\; a semicolon\\\\ and',
      '\ta second line\\nhere',
      'LOCATION:Student Activities Center\\, Room 302',
      'URL:https://sbengaged.stonybrook.edu/rsvp?id=23',
      'END:VEVENT',
    ))

    expect(event).toMatchObject({
      summary: 'Men’s Volleyball 🏐 Practice',
      description: 'This is a long description, with a comma; a semicolon\\ anda second line\nhere',
      location: 'Student Activities Center, Room 302',
    })
  })

  it('reads a time only when it is given in UTC', () => {
    const events = parseCalendar(lines(
      'BEGIN:VEVENT', 'SUMMARY:Local', 'DTSTART;TZID=America/New_York:20261201T120000', 'DTEND;TZID=America/New_York:20261201T130000', 'END:VEVENT',
      'BEGIN:VEVENT', 'SUMMARY:All day', 'DTSTART;VALUE=DATE:20261201', 'END:VEVENT',
      'BEGIN:VEVENT', 'SUMMARY:No such day', 'DTSTART:20261341T120000Z', 'END:VEVENT',
      'BEGIN:VEVENT', 'SUMMARY:Utc', 'DTSTART:20261201T120000Z', 'END:VEVENT',
    ))

    expect(events.map(event => [event.summary, event.startsAt, event.endsAt])).toEqual([
      ['Local', undefined, undefined],
      ['All day', undefined, undefined],
      ['No such day', undefined, undefined],
      ['Utc', '2026-12-01T12:00:00.000Z', undefined],
    ])
  })

  it('takes the category from the line that names the kind of event', () => {
    const [event] = parseCalendar(lines(
      'BEGIN:VEVENT',
      'CATEGORIES;X-CG-CATEGORY=club_acronym:CHESS',
      'CATEGORIES;X-CG-CATEGORY=event_tags:Games & Entertainment',
      'CATEGORIES;X-CG-CATEGORY=event_type:Competition/Tournament',
      'END:VEVENT',
    ))
    expect(event!.eventType).toBe('Competition/Tournament')
    expect(parseCalendar(lines('BEGIN:VEVENT', 'CATEGORIES;X-CG-CATEGORY=event_tags:Games', 'END:VEVENT'))[0]!.eventType).toBeUndefined()
  })
})

describe('selectWindow', () => {
  it('keeps what starts before the end and is not over at the start, soonest first', () => {
    const events = [
      { summary: 'Upcoming', startsAt: '2026-11-16T18:00:00.000Z' },
      { summary: 'Ongoing', startsAt: '2026-11-02T18:00:00.000Z', endsAt: '2026-12-01T18:00:00.000Z' },
      { summary: 'Expired', startsAt: '2026-11-15T18:00:00.000Z', endsAt: '2026-11-15T19:00:00.000Z' },
      { summary: 'Past without end', startsAt: '2026-11-15T18:00:00.000Z' },
      { summary: 'Starts as the window ends', startsAt: '2026-11-17T12:00:00.000Z' },
      { summary: 'Starts as the window opens', startsAt: '2026-11-16T12:00:00.000Z' },
      { summary: 'Undated' },
    ]

    const selected = selectWindow(events, new Date('2026-11-16T12:00:00.000Z'), new Date('2026-11-17T12:00:00.000Z'))
    expect(selected.map(event => event.summary)).toEqual(['Ongoing', 'Starts as the window opens', 'Upcoming'])
  })
})

describe('normalizeEvent', () => {
  it('turns a calendar event into the columns a sync writes', () => {
    const [event] = parseCalendar(calendar([vevent({
      id: 12345, title: 'Campus=20Mixer', category: 'Social', description: 'Meet new people', location: 'Student Activities Center, United States',
      start: '20260920T180000Z', end: '20260920T200000Z',
    })]))

    expect(normalizeEvent(event!)).toEqual({
      success: true,
      event: {
        externalId: '12345',
        sourceUrl: 'https://sbengaged.stonybrook.edu/rsvp?id=12345',
        title: 'Campus Mixer',
        description: 'Meet new people',
        category: 'Social',
        startsAt: new Date('2026-09-20T18:00:00.000Z'),
        endsAt: new Date('2026-09-20T20:00:00.000Z'),
        locationName: 'Student Activities Center, United States',
      },
    })
  })

  it('stores no location when SB Engaged shows one only to people signed in to it', () => {
    for (const location of [
      ' Sign in to download the location',
      'Private Location (sign in to display)',
      'Register to receive location details!, United States',
    ]) {
      const normalized = normalizeEvent({ summary: 'Workshop', startsAt: '2026-09-20T18:00:00.000Z', location, url: 'https://sbengaged.stonybrook.edu/rsvp?id=23' })
      expect(normalized).toMatchObject({ success: true, event: { locationName: null } })
    }
  })

  it('stores empty text as nothing and drops an end that comes before the start', () => {
    const normalized = normalizeEvent({
      summary: ' Workshop ', description: '  ', eventType: '', location: ' ', startsAt: '2026-09-20T18:00:00.000Z', endsAt: '2026-09-20T17:00:00.000Z',
      url: 'https://sbengaged.stonybrook.edu/rsvp?id=23',
    })
    expect(normalized).toMatchObject({ success: true, event: { title: 'Workshop', description: null, category: null, locationName: null, endsAt: null } })
  })

  it('takes the id from the link and writes the link in one form', () => {
    const base = { summary: 'Workshop', startsAt: '2026-09-20T18:00:00.000Z' }
    expect(normalizeEvent({ ...base, url: 'https://sbengaged.stonybrook.edu/chess/rsvp_boot?id=77&utm=x#event_host' })).toMatchObject({
      success: true, event: { externalId: '77', sourceUrl: 'https://sbengaged.stonybrook.edu/rsvp?id=77' },
    })
    expect(normalizeEvent({ ...base, url: '/rsvp?id=78' })).toMatchObject({ success: true, event: { externalId: '78' } })
  })

  it('refuses an event without an id, a name or a start', () => {
    const url = 'https://sbengaged.stonybrook.edu/rsvp?id=4'
    const startsAt = '2026-09-20T18:00:00.000Z'
    expect(normalizeEvent({ summary: 'No link', startsAt })).toEqual({ success: false, reason: 'missing_event_id' })
    expect(normalizeEvent({ summary: 'No id', startsAt, url: 'https://sbengaged.stonybrook.edu/rsvp' })).toEqual({ success: false, reason: 'missing_event_id' })
    expect(normalizeEvent({ summary: 'Id not a number', startsAt, url: 'https://sbengaged.stonybrook.edu/rsvp?id=4a' })).toEqual({ success: false, reason: 'missing_event_id' })
    expect(normalizeEvent({ summary: 'Not a link', startsAt, url: 'https://[' })).toEqual({ success: false, reason: 'missing_event_id' })
    expect(normalizeEvent({ url, startsAt })).toEqual({ success: false, reason: 'missing_event_name' })
    expect(normalizeEvent({ summary: '  ', url, startsAt })).toEqual({ success: false, reason: 'missing_event_name' })
    expect(normalizeEvent({ summary: 'No time', url })).toEqual({ success: false, reason: 'missing_start_time' })
    expect(normalizeEvent({ summary: 'Bad time', url, startsAt: 'soon' })).toEqual({ success: false, reason: 'missing_start_time' })
  })
})
