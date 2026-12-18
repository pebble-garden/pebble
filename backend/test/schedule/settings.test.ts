import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { AvailabilityWindowsSchema, ScheduleSchema } from '../../../shared/schedule.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { replaceAvailabilityWindows, saveSchedule } from '../../src/schedule/service.js'
import { createHarness } from '../harness.js'

const h = createHarness()

const window = (dayOfWeek: number, startTime: string, endTime: string) => ({ dayOfWeek, startTime, endTime })

describe('GET /api/schedule', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', '/api/schedule')).status).toBe(401)
  })

  it('answers the defaults at revision 0 before the first save', async () => {
    const { token } = await h.user()
    const read = await h.request('GET', '/api/schedule', { token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ revision: 0, timeZone: null, showAvailability: false })
    expect(ScheduleSchema.safeParse(read.body).success).toBe(true)
  })

  it('answers only the signed-in user\'s own schedule', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await h.request('PUT', '/api/schedule', { token: a.token, body: { expectedRevision: 0, timeZone: 'America/New_York', showAvailability: true } })
    expect((await h.request('GET', '/api/schedule', { token: b.token })).body).toEqual({ revision: 0, timeZone: null, showAvailability: false })
  })
})

describe('PUT /api/schedule', () => {
  it('needs a session', async () => {
    expect((await h.request('PUT', '/api/schedule', { body: { expectedRevision: 0, timeZone: null, showAvailability: false } })).status).toBe(401)
  })

  it('saves the time zone and the sharing choice and moves the revision on', async () => {
    const { token } = await h.user()
    const first = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: 'America/New_York', showAvailability: false } })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ revision: 1, timeZone: 'America/New_York', showAvailability: false })
    const second = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 1, timeZone: 'Europe/Berlin', showAvailability: true } })
    expect(second.body).toEqual({ revision: 2, timeZone: 'Europe/Berlin', showAvailability: true })
    expect((await h.request('GET', '/api/schedule', { token })).body).toEqual(second.body)
  })

  it('saves a schedule without a time zone, and clears a saved one', async () => {
    const { token } = await h.user()
    const first = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: null, showAvailability: true } })
    expect(first.body).toEqual({ revision: 1, timeZone: null, showAvailability: true })
    await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 1, timeZone: 'UTC', showAvailability: true } })
    const cleared = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 2, timeZone: null, showAvailability: false } })
    expect(cleared.body).toEqual({ revision: 3, timeZone: null, showAvailability: false })
  })

  it('refuses a save made against an older revision and changes nothing', async () => {
    const { token } = await h.user()
    await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: 'UTC', showAvailability: false } })
    const stale = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: 'Europe/Berlin', showAvailability: true } })
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await h.request('GET', '/api/schedule', { token })).body).toEqual({ revision: 1, timeZone: 'UTC', showAvailability: false })
  })

  it('refuses a first save that expects a schedule to exist already', async () => {
    const { token } = await h.user()
    const ahead = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 3, timeZone: 'UTC', showAvailability: false } })
    expect(ahead.status).toBe(409)
    expect(ahead.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 0 } })
  })

  it.each([
    ['a fixed offset', '+02:00'],
    ['an abbreviation', 'EST'],
    ['a zone nobody defines', 'Mars/Olympus_Mons'],
    ['an empty name', ''],
    ['a name over 100 characters', `Etc/${'x'.repeat(100)}`],
  ])('refuses %s as the time zone', async (_name, timeZone) => {
    const { token } = await h.user()
    const refused = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone, showAvailability: false } })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
    expect(await h.db.select().from(scheduleSettings)).toEqual([])
  })

  it('refuses a body with a missing or an unknown field', async () => {
    const { token } = await h.user()
    const missing = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: 'UTC' } })
    expect(missing.status).toBe(400)
    const unknown = await h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone: 'UTC', showAvailability: true, userId: crypto.randomUUID() } })
    expect(unknown.status).toBe(400)
    expect(unknown.body.error.code).toBe('invalid_request')
  })

  it('refuses a zone the database does not know, whatever the caller checked', async () => {
    const { id } = await h.user()
    await expect(saveSchedule(h.deps, id, { expectedRevision: 0, timeZone: 'Mars/Olympus_Mons', showAvailability: false }))
      .rejects.toMatchObject({ status: 400, code: 'invalid_time_zone' })
    expect(await h.db.select().from(scheduleSettings)).toEqual([])
  })

  it('lets one of two saves made at once through and refuses the other', async () => {
    const { token } = await h.user()
    const zones = ['America/New_York', 'Europe/Berlin']
    const results = await Promise.all(zones.map(timeZone => h.request('PUT', '/api/schedule', { token, body: { expectedRevision: 0, timeZone, showAvailability: false } })))
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const winner = results.find(result => result.status === 200)!
    expect((await h.request('GET', '/api/schedule', { token })).body).toEqual({ revision: 1, timeZone: winner.body.timeZone, showAvailability: false })
  })
})

describe('GET /api/schedule/windows', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', '/api/schedule/windows')).status).toBe(401)
  })

  it('is empty before any window is saved', async () => {
    const { token } = await h.user()
    const read = await h.request('GET', '/api/schedule/windows', { token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ windows: [] })
  })
})

describe('PUT /api/schedule/windows', () => {
  it('needs a session', async () => {
    expect((await h.request('PUT', '/api/schedule/windows', { body: { windows: [] } })).status).toBe(401)
  })

  it('replaces the whole list and answers it ordered by day and start', async () => {
    const { token } = await h.user()
    const saved = await h.request('PUT', '/api/schedule/windows', { token, body: { windows: [window(3, '18:00:00', '24:00:00'), window(1, '13:30:00', '15:00:00'), window(1, '09:00:00', '11:00:00')] } })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ windows: [window(1, '09:00:00', '11:00:00'), window(1, '13:30:00', '15:00:00'), window(3, '18:00:00', '24:00:00')] })
    expect(AvailabilityWindowsSchema.safeParse(saved.body).success).toBe(true)

    const replaced = await h.request('PUT', '/api/schedule/windows', { token, body: { windows: [window(6, '00:00:00', '24:00:00')] } })
    expect(replaced.body).toEqual({ windows: [window(6, '00:00:00', '24:00:00')] })
    expect((await h.request('GET', '/api/schedule/windows', { token })).body).toEqual(replaced.body)

    const emptied = await h.request('PUT', '/api/schedule/windows', { token, body: { windows: [] } })
    expect(emptied.body).toEqual({ windows: [] })
    expect(await h.db.select().from(availabilityWindows)).toEqual([])
  })

  it('keeps windows that touch without overlapping, on one day and across days', async () => {
    const { token } = await h.user()
    const windows = [window(2, '09:00:00', '10:00:00'), window(2, '10:00:00', '12:00:00'), window(2, '23:00:00', '24:00:00'), window(3, '00:00:00', '01:00:00'), window(4, '09:00:00', '12:00:00')]
    const saved = await h.request('PUT', '/api/schedule/windows', { token, body: { windows } })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ windows })
  })

  it.each([
    ['one inside another', [window(2, '09:00:00', '12:00:00'), window(2, '10:00:00', '11:00:00')]],
    ['two that share part of their time', [window(2, '10:00:00', '13:00:00'), window(2, '09:00:00', '10:00:01')]],
    ['two that start together', [window(5, '09:00:00', '10:00:00'), window(5, '09:00:00', '11:00:00')]],
    ['the same window twice', [window(0, '09:00:00', '10:00:00'), window(0, '09:00:00', '10:00:00')]],
  ])('refuses %s on one day and keeps the saved list', async (_name, windows) => {
    const { token } = await h.user()
    const kept = [window(1, '08:00:00', '09:00:00')]
    await h.request('PUT', '/api/schedule/windows', { token, body: { windows: kept } })
    const refused = await h.request('PUT', '/api/schedule/windows', { token, body: { windows } })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('overlapping_windows')
    expect((await h.request('GET', '/api/schedule/windows', { token })).body).toEqual({ windows: kept })
  })

  it.each([
    ['a window that ends before it starts', [window(1, '12:00:00', '09:00:00')]],
    ['a window of no length', [window(1, '09:00:00', '09:00:00')]],
    ['a day that does not exist', [window(7, '09:00:00', '10:00:00')]],
    ['a time that does not exist', [window(1, '09:00:00', '24:30:00')]],
    ['a time without seconds', [window(1, '09:00', '10:00')]],
    ['more than 56 windows', Array.from({ length: 57 }, (_, index) => window(index % 7, `${String(Math.floor(index / 7)).padStart(2, '0')}:00:00`, `${String(Math.floor(index / 7)).padStart(2, '0')}:30:00`))],
  ])('refuses %s', async (_name, windows) => {
    const { token } = await h.user()
    const refused = await h.request('PUT', '/api/schedule/windows', { token, body: { windows } })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
    expect(await h.db.select().from(availabilityWindows)).toEqual([])
  })

  it('saves 56 windows, the most a list may hold', async () => {
    const { token } = await h.user()
    const windows = Array.from({ length: 56 }, (_, index) => window(Math.floor(index / 8), `${String(index % 8 * 2).padStart(2, '0')}:00:00`, `${String(index % 8 * 2 + 1).padStart(2, '0')}:00:00`))
    const saved = await h.request('PUT', '/api/schedule/windows', { token, body: { windows } })
    expect(saved.status).toBe(200)
    expect(saved.body.windows).toHaveLength(56)
  })

  it('leaves another user\'s windows alone', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await h.request('PUT', '/api/schedule/windows', { token: a.token, body: { windows: [window(1, '09:00:00', '10:00:00')] } })
    await h.request('PUT', '/api/schedule/windows', { token: b.token, body: { windows: [window(1, '09:30:00', '10:30:00')] } })
    expect((await h.request('GET', '/api/schedule/windows', { token: a.token })).body).toEqual({ windows: [window(1, '09:00:00', '10:00:00')] })
    expect((await h.request('GET', '/api/schedule/windows', { token: b.token })).body).toEqual({ windows: [window(1, '09:30:00', '10:30:00')] })
  })

  it('leaves one complete list when two replacements arrive at once', async () => {
    const { id, token } = await h.user()
    const lists = [
      [window(1, '09:00:00', '10:00:00'), window(2, '09:00:00', '10:00:00')],
      [window(1, '09:30:00', '11:00:00'), window(3, '14:00:00', '15:00:00')],
    ]
    const results = await Promise.all(lists.map(windows => h.request('PUT', '/api/schedule/windows', { token, body: { windows } })))
    expect(results.map(result => result.status)).toEqual([200, 200])
    const stored = (await h.request('GET', '/api/schedule/windows', { token })).body.windows
    expect(lists).toContainEqual(stored)
    expect(await h.db.select().from(availabilityWindows).where(eq(availabilityWindows.userId, id))).toHaveLength(2)
  })
})

describe('replaceAvailabilityWindows', () => {
  it('checks the overlap itself, for callers that do not come through the route', async () => {
    const { id } = await h.user()
    await expect(h.db.transaction(tx => replaceAvailabilityWindows(tx, id, [window(1, '09:00:00', '11:00:00'), window(1, '10:00:00', '12:00:00')])))
      .rejects.toMatchObject({ status: 400, code: 'overlapping_windows' })
    expect(await h.db.select().from(availabilityWindows)).toEqual([])
  })
})
