import { and, eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { ErrorResponseSchema } from '../../shared/api.js'
import { MyUsageSchema, UsageSummarySchema, UsageUsersSchema } from '../../shared/usage.js'
import { messages } from '../src/conversations/schema.js'
import { rateLimits } from '../src/http/schema.js'
import { photos } from '../src/photos/schema.js'
import { profiles } from '../src/profile/schema.js'
import { usageDays, usagePresence } from '../src/usage/schema.js'
import { createFixtures, type TestUser } from './fixtures.js'
import { createHarness, testEnv } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

beforeEach(() => { h.env.DASHBOARD_ADMIN_USER_IDS = [] })

/** An onboarded user whom the server's settings name as a dashboard admin. */
async function admin() {
  const user = await f.onboarded()
  h.env.DASHBOARD_ADMIN_USER_IDS = [user.id]
  return user
}

const beat = (user: TestUser) => h.request('POST', '/api/usage/heartbeat', { token: user.token })
const open = (user: TestUser) => h.request('POST', '/api/usage/profile-open', { token: user.token })
const summary = async () => UsageSummarySchema.parse((await h.request('GET', '/api/usage/summary')).body)
const mine = async (user: TestUser) => MyUsageSchema.parse((await h.request('GET', '/api/usage', { token: user.token })).body)
const people = (user: TestUser, query = '') => h.request('GET', `/api/usage/admin/users${query}`, { token: user.token })
const photoOf = (viewer: TestUser, userId: string) =>
  h.app.request(`/api/usage/admin/users/${userId}/photo`, { headers: { Authorization: `Bearer ${viewer.token}` } })
const codeOf = async (answer: Response) => ErrorResponseSchema.parse(await answer.json()).error.code

/** Fills all but the last of the current window of a user's limit `name`, as if they had sent that many. */
async function nearlySpent(name: string, user: TestUser, max: number) {
  await h.db.insert(rateLimits).values({ key: `${name}:${user.id}`, windowStart: new Date(), count: max - 1 })
}

/** The UTC day `daysAgo` days before today, on the database's clock. */
async function day(daysAgo = 0) {
  const { rows } = await h.db.execute<{ day: string }>(sql`select to_char((now() at time zone 'utc')::date - ${daysAgo}::int, 'YYYY-MM-DD') as day`)
  return rows[0]!.day
}

/** Puts a user's last heartbeat `seconds` ago and returns the instant stored. */
async function lastBeat(user: TestUser, seconds: number) {
  const at = sql`now() - make_interval(secs => ${seconds})`
  const [row] = await h.db.insert(usagePresence).values({ userId: user.id, lastBeat: at })
    .onConflictDoUpdate({ target: usagePresence.userId, set: { lastBeat: at } })
    .returning({ lastBeat: usagePresence.lastBeat })
  return row!.lastBeat
}

async function seenAt(user: TestUser) {
  const [row] = await h.db.select().from(usagePresence).where(eq(usagePresence.userId, user.id))
  return row?.lastBeat ?? null
}

/** Whole seconds between two stored heartbeats: the time the later one is credited from. */
const wholeSeconds = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / 1000)

/** Records a user's activity on the day `daysAgo` days back. */
async function used(user: TestUser, daysAgo: number, values: { seconds?: number, profileOpens?: number }) {
  await h.db.insert(usageDays).values({ userId: user.id, day: sql`(now() at time zone 'utc')::date - ${daysAgo}::int`, ...values })
}

const daysOf = (user: TestUser) => h.db.select({ day: usageDays.day, seconds: usageDays.seconds, profileOpens: usageDays.profileOpens })
  .from(usageDays).where(eq(usageDays.userId, user.id)).orderBy(usageDays.day)

/** Moves the messages of a conversation to `hours` ago, in the order given. */
async function sentAgo(conversationId: string, hours: number[]) {
  for (const [index, ago] of hours.entries()) {
    await h.db.update(messages).set({ createdAt: sql`now() - make_interval(hours => ${ago})` })
      .where(and(eq(messages.conversationId, conversationId), eq(messages.seq, index + 1)))
  }
}

describe('POST /api/usage/heartbeat', () => {
  it('records that the user is here now, with no time yet for a first beat', async () => {
    const user = await h.user()
    const answer = await beat(user)
    expect(answer.status).toBe(204)
    expect(answer.body).toBeNull()
    expect(Math.abs(Date.now() - (await seenAt(user))!.getTime())).toBeLessThan(10_000)
    expect(await daysOf(user)).toEqual([{ day: await day(), seconds: 0, profileOpens: 0 }])
  })

  it('credits the whole seconds since the last beat to today', async () => {
    const user = await h.user()
    const before = await lastBeat(user, 30.2)
    expect((await beat(user)).status).toBe(204)
    const gap = wholeSeconds(before, (await seenAt(user))!)
    expect(gap).toBeGreaterThanOrEqual(30)
    expect(await daysOf(user)).toEqual([{ day: await day(), seconds: gap, profileOpens: 0 }])
  })

  it('adds to the time and keeps the profile opens already recorded today', async () => {
    const user = await h.user()
    await used(user, 0, { seconds: 100, profileOpens: 4 })
    const before = await lastBeat(user, 20.2)
    await beat(user)
    expect(await daysOf(user)).toMatchObject([{ seconds: 100 + wholeSeconds(before, (await seenAt(user))!), profileOpens: 4 }])
  })

  it('ignores a beat less than ten seconds after the last one', async () => {
    const user = await h.user()
    await used(user, 0, { seconds: 40 })
    const before = await lastBeat(user, 5)
    expect((await beat(user)).status).toBe(204)
    expect(await seenAt(user)).toEqual(before)
    expect(await daysOf(user)).toMatchObject([{ seconds: 40 }])
  })

  it('credits a gap of 65 seconds in full', async () => {
    const user = await h.user()
    const before = await lastBeat(user, 65.2)
    await beat(user)
    const gap = wholeSeconds(before, (await seenAt(user))!)
    // 65, unless this run stalled for most of a second between the two beats.
    expect(await daysOf(user)).toMatchObject([{ seconds: gap === 65 ? 65 : 15 }])
  })

  it('credits a longer gap as 15 seconds, however long it was', async () => {
    const [back, away] = [await h.user(), await h.user()]
    await lastBeat(back, 66)
    await lastBeat(away, 3 * 24 * 3600)
    await beat(back)
    await beat(away)
    expect(await daysOf(back)).toEqual([{ day: await day(), seconds: 15, profileOpens: 0 }])
    expect(await daysOf(away)).toEqual([{ day: await day(), seconds: 15, profileOpens: 0 }])
  })

  it('never records more than 24 hours in a day', async () => {
    const user = await h.user()
    await used(user, 0, { seconds: 86_390 })
    await lastBeat(user, 30.2)
    await beat(user)
    expect(await daysOf(user)).toMatchObject([{ seconds: 86_400 }])
  })

  it('counts the time once when two devices beat together', async () => {
    const user = await h.user()
    const before = await lastBeat(user, 30.2)
    const answers = await Promise.all([beat(user), beat(user)])
    expect(answers.map(answer => answer.status)).toEqual([204, 204])
    expect(await daysOf(user)).toMatchObject([{ seconds: wholeSeconds(before, (await seenAt(user))!) }])
  })

  it('takes two first beats at once', async () => {
    const user = await h.user()
    const answers = await Promise.all([beat(user), beat(user)])
    expect(answers.map(answer => answer.status)).toEqual([204, 204])
    expect(await daysOf(user)).toEqual([{ day: await day(), seconds: 0, profileOpens: 0 }])
  })

  it('keeps each user’s time apart', async () => {
    const [one, other] = [await h.user(), await h.user()]
    await lastBeat(one, 40.2)
    await lastBeat(other, 5)
    await beat(one)
    expect((await daysOf(one))[0]!.seconds).toBeGreaterThanOrEqual(40)
    expect(await daysOf(other)).toEqual([])
  })

  it('refuses a request without a session and records nothing', async () => {
    const answer = await h.request('POST', '/api/usage/heartbeat')
    expect(answer.status).toBe(401)
    expect(answer.body.error.code).toBe('unauthenticated')
    expect(await h.db.$count(usagePresence)).toBe(0)
  })

  it('takes twelve beats a minute from a user, then refuses', async () => {
    const [user, other] = [await h.user(), await h.user()]
    for (let sent = 0; sent < 12; sent += 1) expect((await beat(user)).status).toBe(204)
    const refused = await beat(user)
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await beat(other)).status).toBe(204)
  })
})

describe('POST /api/usage/profile-open', () => {
  it('counts a profile opened today, without touching time or presence', async () => {
    const user = await h.user()
    const answer = await open(user)
    expect(answer.status).toBe(204)
    expect(answer.body).toBeNull()
    await open(user)
    expect(await daysOf(user)).toEqual([{ day: await day(), seconds: 0, profileOpens: 2 }])
    expect(await seenAt(user)).toBeNull()
  })

  it('keeps the time already recorded today', async () => {
    const user = await h.user()
    await used(user, 0, { seconds: 50, profileOpens: 1 })
    await used(user, 1, { seconds: 70, profileOpens: 9 })
    await open(user)
    expect(await daysOf(user)).toEqual([
      { day: await day(1), seconds: 70, profileOpens: 9 },
      { day: await day(), seconds: 50, profileOpens: 2 },
    ])
  })

  it('counts every one of several opened at once, for their own user only', async () => {
    const [user, other] = [await h.user(), await h.user()]
    const answers = await Promise.all(Array.from({ length: 6 }, () => open(user)))
    expect(answers.every(answer => answer.status === 204)).toBe(true)
    expect(await daysOf(user)).toMatchObject([{ profileOpens: 6 }])
    expect(await daysOf(other)).toEqual([])
  })

  it('refuses a request without a session and records nothing', async () => {
    const answer = await h.request('POST', '/api/usage/profile-open')
    expect(answer.status).toBe(401)
    expect(answer.body.error.code).toBe('unauthenticated')
    expect(await h.db.$count(usageDays)).toBe(0)
  })

  it('takes 300 an hour from a user, then refuses and counts no more', async () => {
    const [user, other] = [await h.user(), await h.user()]
    await nearlySpent('usage.profile-open', user, 300)
    expect((await open(user)).status).toBe(204)
    const refused = await open(user)
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
    expect(await daysOf(user)).toMatchObject([{ profileOpens: 1 }])
    expect((await open(other)).status).toBe(204)
  })
})

describe('GET /api/usage/summary', () => {
  it('answers without a session: zeros and thirty empty days when nothing has happened', async () => {
    const answer = await h.request('GET', '/api/usage/summary')
    expect(answer.status).toBe(200)
    const body = UsageSummarySchema.parse(answer.body)
    expect(Math.abs(Date.now() - new Date(body.generatedAt).getTime())).toBeLessThan(10_000)
    expect(body).toMatchObject({
      totalUsers: 0, onlineNow: 0, activeToday: 0, active7d: 0, active30d: 0,
      minutesTotal: 0, profileOpensTotal: 0, messagesTotal: 0, messages24h: 0, messages7d: 0,
    })
    expect(body.series).toHaveLength(30)
    expect(body.series[0]).toEqual({ day: await day(29), activeUsers: 0, minutes: 0, profileOpens: 0 })
    expect(body.series[29]).toEqual({ day: await day(), activeUsers: 0, minutes: 0, profileOpens: 0 })
    expect(body.series.map(entry => entry.day)).toEqual([...body.series.map(entry => entry.day)].sort())
  })

  it('counts people with a profile, and as online those seen in the last two minutes', async () => {
    const [now, recent, gone] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    // One more with a profile who has never opened the app, and one who has not made a profile.
    await f.onboarded()
    await h.user()
    await lastBeat(now, 0)
    await lastBeat(recent, 110)
    await lastBeat(gone, 121)
    expect(await summary()).toMatchObject({ totalUsers: 4, onlineNow: 2 })
  })

  it('counts as active whoever spent time in the app today, in the last 7 days and in the last 30', async () => {
    const [today, week, month, older, looker] = [await h.user(), await h.user(), await h.user(), await h.user(), await h.user()]
    await used(today, 0, { seconds: 1 })
    await used(today, 3, { seconds: 500 })
    await used(week, 6, { seconds: 30 })
    await used(month, 7, { seconds: 30 })
    await used(month, 29, { seconds: 30 })
    await used(older, 30, { seconds: 4000 })
    // Opening profiles is not time in the app.
    await used(looker, 0, { seconds: 0, profileOpens: 5 })
    expect(await summary()).toMatchObject({ activeToday: 1, active7d: 2, active30d: 3 })
  })

  it('totals minutes and profile opens over all time, and by day over the last thirty', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await used(a, 0, { seconds: 119, profileOpens: 3 })
    await used(b, 0, { seconds: 61, profileOpens: 2 })
    await used(b, 29, { seconds: 59, profileOpens: 1 })
    await used(a, 30, { seconds: 6000, profileOpens: 10 })
    const body = await summary()
    // 6239 seconds in all, and whole minutes only.
    expect(body).toMatchObject({ minutesTotal: 103, profileOpensTotal: 16 })
    expect(body.series[29]).toEqual({ day: await day(), activeUsers: 2, minutes: 3, profileOpens: 5 })
    expect(body.series[0]).toEqual({ day: await day(29), activeUsers: 1, minutes: 0, profileOpens: 1 })
    expect(body.series.slice(1, 29).every(entry => entry.activeUsers === 0 && entry.minutes === 0 && entry.profileOpens === 0)).toBe(true)
  })

  it('counts messages in all, in the last 24 hours and in the last 7 days', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    const conversationId = await f.conversation(a, b, [
      { from: a, body: 'long ago' }, { from: b, body: 'last week' }, { from: a, body: 'yesterday' }, { from: b, body: 'today' }, { from: a, body: 'just now' },
    ])
    await sentAgo(conversationId, [8 * 24, 6 * 24, 25, 23, 0])
    expect(await summary()).toMatchObject({ messagesTotal: 5, messages24h: 2, messages7d: 4 })
  })

  it('takes 60 requests a minute from an address, then refuses', async () => {
    const answers = await Promise.all(Array.from({ length: 60 }, () => h.request('GET', '/api/usage/summary')))
    expect(answers.every(answer => answer.status === 200)).toBe(true)
    const refused = await h.request('GET', '/api/usage/summary')
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
  })
})

describe('GET /api/usage', () => {
  it('gives someone with no activity zeros, thirty empty days and no last visit', async () => {
    const user = await h.user()
    const answer = await h.request('GET', '/api/usage', { token: user.token })
    expect(answer.status).toBe(200)
    const body = MyUsageSchema.parse(answer.body)
    expect(body).toMatchObject({ minutesUsed: 0, daysActive: 0, profileOpens: 0, messagesSent: 0, messagesReceived: 0, lastSeenAt: null })
    expect(body.series[0]).toEqual({ day: await day(29), minutes: 0, profileOpens: 0 })
    expect(body.series[29]).toEqual({ day: await day(), minutes: 0, profileOpens: 0 })
    expect(await h.db.$count(usageDays)).toBe(0)
  })

  it('gives the user their own time, days, profile opens and last visit, and nobody else’s', async () => {
    const [user, other] = [await h.user(), await h.user()]
    await used(user, 0, { seconds: 150, profileOpens: 2 })
    await used(user, 29, { seconds: 59, profileOpens: 1 })
    await used(user, 30, { seconds: 600 })
    await used(user, 400, { seconds: 0, profileOpens: 7 })
    await used(other, 0, { seconds: 3000, profileOpens: 40 })
    const seen = await lastBeat(user, 600)
    await lastBeat(other, 0)

    const body = await mine(user)
    // 809 seconds on three days; the fourth day had profile opens only.
    expect(body).toMatchObject({ minutesUsed: 13, daysActive: 3, profileOpens: 10, lastSeenAt: seen.toISOString() })
    expect(body.series[29]).toEqual({ day: await day(), minutes: 2, profileOpens: 2 })
    expect(body.series[0]).toEqual({ day: await day(29), minutes: 0, profileOpens: 1 })
    expect(body.series.slice(1, 29).every(entry => entry.minutes === 0 && entry.profileOpens === 0)).toBe(true)
  })

  it('counts the messages the user sent and the ones sent to them', async () => {
    const [user, friend, stranger] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.conversation(user, friend, [{ from: user, body: 'one' }, { from: user, body: 'two' }, { from: friend, body: 'three' }])
    await f.conversation(friend, stranger, [{ from: friend, body: 'four' }, { from: stranger, body: 'five' }])
    expect(await mine(user)).toMatchObject({ messagesSent: 2, messagesReceived: 1 })
    expect(await mine(friend)).toMatchObject({ messagesSent: 2, messagesReceived: 3 })
    expect(await mine(stranger)).toMatchObject({ messagesSent: 1, messagesReceived: 1 })
  })

  it('refuses a request without a session', async () => {
    const answer = await h.request('GET', '/api/usage')
    expect(answer.status).toBe(401)
    expect(answer.body.error.code).toBe('unauthenticated')
  })

  it('takes 60 requests a minute from a user, then refuses', async () => {
    const user = await h.user()
    const answers = await Promise.all(Array.from({ length: 60 }, () => h.request('GET', '/api/usage', { token: user.token })))
    expect(answers.every(answer => answer.status === 200)).toBe(true)
    expect((await h.request('GET', '/api/usage', { token: user.token })).status).toBe(429)
  })
})

describe('who is a dashboard admin', () => {
  it('is nobody unless the server’s settings name someone', () => {
    expect(testEnv().DASHBOARD_ADMIN_USER_IDS).toEqual([])
    expect(testEnv({ DASHBOARD_ADMIN_USER_IDS: ' , ' }).DASHBOARD_ADMIN_USER_IDS).toEqual([])
  })

  it('is each user id in a comma-separated list, whatever its case', () => {
    const list = ' 0B6F2A6E-3C1D-4E55-9A51-7C1D2E3F4A5B ,9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'
    expect(testEnv({ DASHBOARD_ADMIN_USER_IDS: list }).DASHBOARD_ADMIN_USER_IDS)
      .toEqual(['0b6f2a6e-3c1d-4e55-9a51-7c1d2e3f4a5b', '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'])
  })

  it('stops the server from starting on an entry that is not a user id', () => {
    expect(() => testEnv({ DASHBOARD_ADMIN_USER_IDS: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f,admin@example.edu' })).toThrow(/DASHBOARD_ADMIN_USER_IDS/)
  })
})

describe('GET /api/usage/admin/users', () => {
  it('refuses everyone while no admin is named', async () => {
    const user = await f.onboarded()
    const answer = await people(user)
    expect(answer.status).toBe(403)
    expect(answer.body.error).toEqual({ code: 'not_admin', message: 'This account does not have dashboard access.' })
  })

  it('refuses a signed-in user who is not an admin', async () => {
    await admin()
    const user = await f.onboarded()
    const answer = await people(user)
    expect(answer.status).toBe(403)
    expect(answer.body.error.code).toBe('not_admin')
  })

  it('refuses a request without a session', async () => {
    await admin()
    const answer = await h.request('GET', '/api/usage/admin/users')
    expect(answer.status).toBe(401)
    expect(answer.body.error.code).toBe('unauthenticated')
  })

  it('gives an admin everyone who has a profile, with their activity', async () => {
    const viewer = await admin()
    const [busy, quiet] = [await f.onboarded(), await f.onboarded({ photo: false })]
    await h.user()
    await used(busy, 0, { seconds: 150, profileOpens: 2 })
    await used(busy, 45, { seconds: 600, profileOpens: 1 })
    await used(busy, 46, { seconds: 0, profileOpens: 4 })
    const seen = await lastBeat(busy, 30)
    await lastBeat(viewer, 500)
    await f.conversation(busy, quiet, [{ from: busy, body: 'one' }, { from: busy, body: 'two' }, { from: quiet, body: 'three' }])

    const answer = await people(viewer)
    expect(answer.status).toBe(200)
    const { items, nextCursor } = UsageUsersSchema.parse(answer.body)
    expect(nextCursor).toBeNull()
    expect(items.map(item => item.id)).toEqual([viewer.id, busy.id, quiet.id].sort())

    const [busyProfile] = await h.db.select().from(profiles).where(eq(profiles.userId, busy.id))
    expect(items.find(item => item.id === busy.id)).toEqual({
      id: busy.id, username: busyProfile!.username, displayName: busyProfile!.displayName, joinedAt: busyProfile!.createdAt.toISOString(),
      lastSeenAt: seen.toISOString(), online: true,
      minutesUsed: 12, daysActive: 2, profileOpens: 7, messagesSent: 2, messagesReceived: 1, hasPhoto: true,
    })
    expect(items.find(item => item.id === quiet.id)).toMatchObject({
      lastSeenAt: null, online: false, minutesUsed: 0, daysActive: 0, profileOpens: 0, messagesSent: 1, messagesReceived: 2, hasPhoto: false,
    })
    expect(items.find(item => item.id === viewer.id)).toMatchObject({ online: false, messagesSent: 0, messagesReceived: 0, hasPhoto: true })
  })

  it('counts a photo only when it is the primary one', async () => {
    const viewer = await admin()
    const user = await f.onboarded({ photo: false })
    await f.photo(user, 2)
    const { items } = UsageUsersSchema.parse((await people(viewer)).body)
    expect(items.find(item => item.id === user.id)!.hasPhoto).toBe(false)
  })

  it('pages through everyone in a fixed order', async () => {
    const viewer = await admin()
    const ids = [viewer.id, (await f.onboarded()).id, (await f.onboarded()).id, (await f.onboarded()).id, (await f.onboarded()).id].sort()

    const first = UsageUsersSchema.parse((await people(viewer, '?limit=2')).body)
    expect(first.items.map(item => item.id)).toEqual(ids.slice(0, 2))
    const second = UsageUsersSchema.parse((await people(viewer, `?limit=2&cursor=${first.nextCursor}`)).body)
    expect(second.items.map(item => item.id)).toEqual(ids.slice(2, 4))
    const last = UsageUsersSchema.parse((await people(viewer, `?limit=2&cursor=${second.nextCursor}`)).body)
    expect(last.items.map(item => item.id)).toEqual(ids.slice(4))
    expect(last.nextCursor).toBeNull()
  })

  it.each(['?limit=0', '?limit=101', '?limit=many'])('refuses %s', async query => {
    const answer = await people(await admin(), query)
    expect(answer.status).toBe(400)
    expect(answer.body.error.code).toBe('invalid_request')
  })

  it('refuses a cursor it did not issue', async () => {
    const answer = await people(await admin(), '?cursor=bm90IGEgY3Vyc29y')
    expect(answer.status).toBe(400)
    expect(answer.body.error.code).toBe('invalid_cursor')
  })

  it('takes 300 requests a minute from an admin, then refuses', async () => {
    const viewer = await admin()
    const answers = await Promise.all(Array.from({ length: 300 }, () => people(viewer, '?limit=1')))
    expect(answers.every(answer => answer.status === 200)).toBe(true)
    expect((await people(viewer)).status).toBe(429)
  })
})

describe('GET /api/usage/admin/users/:userId/photo', () => {
  it('gives an admin a person’s primary photo as it is stored', async () => {
    const viewer = await admin()
    const user = await f.onboarded({ photo: false })
    const second = await f.photo(user, 2)
    const primary = await f.photo(user, 1)
    await h.storage.put(second.objectKey, new Uint8Array([9, 9]), 'image/png')
    await h.storage.put(primary.objectKey, new Uint8Array([1, 2, 3, 4, 5]), 'image/jpeg')

    const answer = await photoOf(viewer, user.id)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('Content-Type')).toBe('image/jpeg')
    expect(answer.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]))
  })

  it('reads the id in any case', async () => {
    const viewer = await admin()
    const user = await f.onboarded()
    expect((await photoOf(viewer, user.id.toUpperCase())).status).toBe(200)
  })

  it('answers 404 for someone without a primary photo, and for nobody at all', async () => {
    const viewer = await admin()
    const user = await f.onboarded({ photo: false })
    await f.photo(user, 2)
    for (const id of [user.id, crypto.randomUUID()]) {
      const answer = await photoOf(viewer, id)
      expect(answer.status).toBe(404)
      expect(await codeOf(answer)).toBe('not_found')
    }
  })

  it('answers 404 when the stored photo is gone', async () => {
    const viewer = await admin()
    const user = await f.onboarded()
    const [row] = await h.db.select().from(photos).where(eq(photos.userId, user.id))
    await h.storage.delete(row!.objectKey)
    expect((await photoOf(viewer, user.id)).status).toBe(404)
  })

  it('refuses an id that is not a user id', async () => {
    const answer = await photoOf(await admin(), 'someone')
    expect(answer.status).toBe(400)
    expect(await codeOf(answer)).toBe('invalid_request')
  })

  it('refuses a signed-in user who is not an admin, their own photo included', async () => {
    await admin()
    const user = await f.onboarded()
    for (const id of [user.id, crypto.randomUUID()]) {
      const answer = await photoOf(user, id)
      expect(answer.status).toBe(403)
      expect(await codeOf(answer)).toBe('not_admin')
    }
  })

  it('refuses a request without a session', async () => {
    await admin()
    const user = await f.onboarded()
    const answer = await h.app.request(`/api/usage/admin/users/${user.id}/photo`)
    expect(answer.status).toBe(401)
    expect(await codeOf(answer)).toBe('unauthenticated')
  })

  it('takes 600 requests a minute from an admin, then refuses', async () => {
    const viewer = await admin()
    await nearlySpent('usage.admin-photo', viewer, 600)
    expect((await photoOf(viewer, viewer.id)).status).toBe(200)
    const refused = await photoOf(viewer, viewer.id)
    expect(refused.status).toBe(429)
    expect(await codeOf(refused)).toBe('rate_limited')
  })
})
