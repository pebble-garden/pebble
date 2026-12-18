import { eq, getTableName, isTable, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { AccountSummarySchema } from '../../shared/account.js'
import { usernameRuleMessage } from '../../shared/username.js'
import { createApp } from '../src/app.js'
import { accounts, sessions, users } from '../src/auth/schema.js'
import { blocks } from '../src/blocks/schema.js'
import { connections } from '../src/connections/schema.js'
import { conversations, messages } from '../src/conversations/schema.js'
import * as schema from '../src/db/schema.js'
import { gardenLedger, gardenWallets } from '../src/garden/schema.js'
import { idempotencyKeys } from '../src/http/schema.js'
import { photoBytes, photos } from '../src/photos/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../src/profile/schema.js'
import { notifyUser } from '../src/push/outbox.js'
import { reports } from '../src/reports/schema.js'
import { availabilityWindows, scheduleSettings } from '../src/schedule/schema.js'
import { usageDays, usagePresence } from '../src/usage/schema.js'
import { createFixtures, turns, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

// The same app, with the events it publishes written down instead of sent.
const published: string[][] = []
const recording = createApp({ ...h.deps, realtime: { publish: async (_db, userIds) => { published.push([...userIds].sort()) } } })
beforeEach(() => { published.length = 0 })

const adult = turns(21, -30)
const onboard = (user: TestUser, body: Record<string, unknown>) => h.request('POST', '/api/account/onboarding', { token: user.token, body })
const account = async (user: TestUser) => (await h.request('GET', '/api/account', { token: user.token })).body
const profileRows = (user: TestUser) => h.db.select().from(profiles).where(eq(profiles.userId, user.id))

describe('GET /api/account', () => {
  it('tells a new user they have no profile and are not onboarded, and writes nothing', async () => {
    const user = await h.user()
    const read = await h.request('GET', '/api/account', { token: user.token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ onboarded: false, profile: null })
    expect(await profileRows(user)).toEqual([])
  })

  it('gives an onboarded user their profile, with interests in the order they were added', async () => {
    const user = await f.onboarded({ interests: ['Music', 'Coffee', 'Chess club'], birthdate: adult })
    const read = AccountSummarySchema.parse(await account(user))
    expect(read).toEqual({
      onboarded: true,
      profile: { username: `user${user.id.slice(0, 8)}`, displayName: `User ${user.id.slice(0, 8)}`, bio: 'Here for coffee and long walks.', birthdate: adult, city: 'Stony Brook', interests: ['Music', 'Coffee', 'Chess club'] },
    })
  })

  it('counts a profile without a birthdate as not onboarded', async () => {
    const user = await h.user()
    await h.db.insert(profiles).values({ userId: user.id, username: 'Early Bird', displayName: 'Early' })
    expect(await account(user)).toEqual({ onboarded: false, profile: { username: 'Early Bird', displayName: 'Early', bio: null, birthdate: null, city: null, interests: [] } })
  })

  it('refuses a request without a session', async () => {
    const read = await h.request('GET', '/api/account')
    expect(read.status).toBe(401)
    expect(read.body.error.code).toBe('unauthenticated')
  })
})

describe('POST /api/account/onboarding', () => {
  it('creates the profile and nothing else, and answers with the account', async () => {
    const user = await h.user()
    const saved = await onboard(user, { username: 'sam.lee_9', displayName: 'Sam Lee', birthdate: adult })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ onboarded: true, profile: { username: 'sam.lee_9', displayName: 'Sam Lee', bio: null, birthdate: adult, city: null, interests: [] } })
    expect(await account(user)).toEqual(saved.body)
    expect(await profileRows(user)).toMatchObject([{ username: 'sam.lee_9', displayName: 'Sam Lee', birthdate: adult }])
    // Every other row of a user appears with its first save.
    const written = []
    for (const table of Object.values<unknown>(schema).filter(isTable)) {
      const { rows } = await h.db.execute(sql`select 1 from ${table} limit 1`)
      if (rows.length > 0) written.push(getTableName(table))
    }
    expect(written.sort()).toEqual(['profiles', 'rate_limits', 'sessions', 'users'])
  })

  it('stores a new username trimmed and in lower case', async () => {
    const user = await h.user()
    const saved = await onboard(user, { username: '  Sam.Lee_9 ', displayName: '  Sam  ', birthdate: adult })
    expect(saved.body.profile).toMatchObject({ username: 'sam.lee_9', displayName: 'Sam' })
  })

  it('refuses a username outside 3 to 30 of a-z, 0-9, dot and underscore', async () => {
    const user = await h.user()
    for (const username of ['ab', 'a'.repeat(31), 'has space', 'émile', 'dash-ed', 'at@sign']) {
      const refused = await onboard(user, { username, displayName: 'Sam', birthdate: adult })
      expect([username, refused.status]).toEqual([username, 400])
      expect(refused.body.error).toEqual({ code: 'invalid_username', message: usernameRuleMessage })
    }
    expect((await onboard(user, { username: 'abc', displayName: 'Sam', birthdate: adult })).status).toBe(200)
    expect(await profileRows(user)).toHaveLength(1)
  })

  it('refuses a username someone else has, whatever its case', async () => {
    const [first, second] = [await h.user(), await h.user()]
    await h.db.insert(profiles).values({ userId: first.id, username: 'Alice', displayName: 'Alice', birthdate: adult })
    for (const username of ['alice', 'ALICE']) {
      const refused = await onboard(second, { username, displayName: 'Other Alice', birthdate: adult })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toEqual({ code: 'username_taken', message: 'That username is taken. Choose another.' })
    }
    expect(await profileRows(second)).toEqual([])
    expect(await profileRows(first)).toMatchObject([{ username: 'Alice' }])
  })

  it('gives a name to one of two users who ask for it at the same moment', async () => {
    const [first, second] = [await h.user(), await h.user()]
    const answers = await Promise.all([first, second].map(user => onboard(user, { username: 'wanted', displayName: 'Me', birthdate: adult })))
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    expect(await h.db.select({ username: profiles.username }).from(profiles)).toEqual([{ username: 'wanted' }])
  })

  it('admits someone on their eighteenth birthday and nobody younger', async () => {
    const [today, tomorrow] = [await h.user(), await h.user()]
    expect((await onboard(today, { username: 'eighteen', displayName: 'Today', birthdate: turns(18) })).status).toBe(200)
    for (const birthdate of [turns(18, 1), turns(12), turns(0, 5)]) {
      const refused = await onboard(tomorrow, { username: 'seventeen', displayName: 'Tomorrow', birthdate })
      expect(refused.status).toBe(400)
      expect(refused.body.error).toEqual({ code: 'underage', message: 'You must be at least 18 to use Pebble.' })
    }
    expect(await profileRows(tomorrow)).toEqual([])
    expect(await account(tomorrow)).toEqual({ onboarded: false, profile: null })
  })

  it('refuses a body that is not exactly a name, a username and a real date', async () => {
    const good = { username: 'sam', displayName: 'Sam', birthdate: adult }
    const bodies = [
      { ...good, birthdate: '2001-02-30' }, { ...good, birthdate: '01/02/2001' }, { ...good, birthdate: null },
      { ...good, displayName: '   ' }, { ...good, displayName: 'x'.repeat(121) }, { ...good, displayName: 'nul\u0000' },
      { ...good, username: '' }, { ...good, username: 'x'.repeat(81) },
      { username: 'sam', displayName: 'Sam' }, { ...good, bio: 'More' }, { ...good, initialTimeZone: 'America/New_York' },
    ]
    for (const body of bodies) {
      const refused = await onboard(await h.user(), body)
      expect([body, refused.status, refused.body.error.code]).toEqual([body, 400, 'invalid_request'])
    }
    expect(await h.db.select().from(profiles)).toEqual([])
  })

  it('saves the names again when the same birthdate is sent, and refuses another birthdate', async () => {
    const user = await h.user()
    await onboard(user, { username: 'sam', displayName: 'Sam', birthdate: adult })
    const again = await onboard(user, { username: 'sam', displayName: 'Sam', birthdate: adult })
    expect(again.status).toBe(200)
    const renamed = await onboard(user, { username: 'samuel', displayName: 'Samuel', birthdate: adult })
    expect(renamed.body.profile).toMatchObject({ username: 'samuel', displayName: 'Samuel', birthdate: adult })
    const refused = await onboard(user, { username: 'samuel', displayName: 'Samuel', birthdate: turns(30) })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('birthdate_locked')
    expect(await profileRows(user)).toMatchObject([{ username: 'samuel', birthdate: adult }])
  })

  it('completes a profile that has no birthdate and keeps the rest of it, an older username included', async () => {
    const user = await h.user()
    await h.db.insert(profiles).values({ userId: user.id, username: 'Early Bird', displayName: 'Early', bio: 'Been here a while.', city: 'Port Jefferson' })
    await h.db.insert(profileInterests).values({ userId: user.id, label: 'Coffee' })
    const saved = await onboard(user, { username: 'Early Bird', displayName: 'Early B.', birthdate: adult })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ onboarded: true, profile: { username: 'Early Bird', displayName: 'Early B.', bio: 'Been here a while.', birthdate: adult, city: 'Port Jefferson', interests: ['Coffee'] } })
    // Changing such a name holds the new one to the rule.
    expect((await onboard(user, { username: 'Early Birdie', displayName: 'Early B.', birthdate: adult })).body.error.code).toBe('invalid_username')
    expect((await onboard(user, { username: 'early.bird', displayName: 'Early B.', birthdate: adult })).body.profile.username).toBe('early.bird')
  })

  it('leaves one profile when the first save arrives twice at once', async () => {
    const user = await h.user()
    const body = { username: 'twice', displayName: 'Twice', birthdate: adult }
    const answers = await Promise.all([onboard(user, body), onboard(user, body)])
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    expect(answers[0]!.body).toEqual(answers[1]!.body)
    expect(await profileRows(user)).toHaveLength(1)
  })

  it('keeps the first birthdate when two different ones arrive at once', async () => {
    const user = await h.user()
    const [older, younger] = [turns(40), turns(20)]
    const answers = await Promise.all([older, younger].map(birthdate => onboard(user, { username: 'either', displayName: 'Either', birthdate })))
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    const kept = answers.find(answer => answer.status === 200)!.body.profile.birthdate
    expect(await profileRows(user)).toMatchObject([{ birthdate: kept }])
  })

  it('refuses a request without a session', async () => {
    expect((await h.request('POST', '/api/account/onboarding', { body: { username: 'sam', displayName: 'Sam', birthdate: adult } })).status).toBe(401)
  })
})

describe('DELETE /api/account', () => {
  const remove = (user: TestUser, body: unknown = { confirm: 'DELETE' }) => h.request('DELETE', '/api/account', { token: user.token, body })
  const count = async (table: PgTable) => (await h.db.select().from(table)).length

  it('deletes the caller, signs them out everywhere and answers with nothing', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    const deleted = await remove(user)
    expect(deleted.status).toBe(204)
    expect(deleted.body).toBeNull()
    expect(await h.db.select().from(users).where(eq(users.id, user.id))).toEqual([])
    expect(await h.db.select().from(sessions).where(eq(sessions.userId, user.id))).toEqual([])
    expect((await h.request('GET', '/api/account', { token: user.token })).status).toBe(401)
    expect((await account(other)).onboarded).toBe(true)
  })

  it('leaves no row in any table that refers to the account, but for the reports they filed', async () => {
    const user = await f.friend()
    const [contact, asked, blocked] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.inDating(user)
    await f.saveSettings(user, { location: true })
    await f.device(user)
    const conversationId = await f.conversation(user, contact, [{ from: user, body: 'Hello' }, { from: contact, body: 'Hi' }])
    await notifyUser(h.db, user.id, contact.id, { kind: 'message', conversationId })
    await f.request(user, asked)
    await f.block(user, blocked)
    await h.db.insert(reports).values({ requestId: crypto.randomUUID(), reporterId: user.id, targetId: blocked.id, reason: 'Harassment', context: '' })
    await h.db.insert(accounts).values({ userId: user.id, providerId: 'credential', accountId: user.id })
    await h.db.insert(gardenWallets).values({ userId: user.id })
    await h.db.insert(gardenLedger).values({ userId: user.id, key: 'daily:2026-12-18', amount: 10 })
    await h.db.insert(usageDays).values({ userId: user.id, day: '2026-12-18', seconds: 60 })
    await h.db.insert(usagePresence).values({ userId: user.id, lastBeat: new Date() })
    await h.db.insert(scheduleSettings).values({ userId: user.id, revision: 1, timeZone: 'America/New_York', showAvailability: true })
    await h.db.insert(availabilityWindows).values({ userId: user.id, dayOfWeek: 1, startTime: '09:00:00', endTime: '12:00:00' })
    await h.db.insert(idempotencyKeys).values({ userId: user.id, scope: 'garden', requestId: crypto.randomUUID(), fingerprint: '0'.repeat(64) })
    await h.db.insert(profileDetails).values({ userId: user.id, revision: 1, education: 'Biology' })
    await h.db.insert(profileCustomizations).values({ userId: user.id, revision: 1 })

    // Every column of every table that refers to users, as the database has them.
    const { rows: references } = await h.db.execute<{ table: string, columns: string[], cascades: boolean }>(sql`
      select c.conrelid::regclass::text as table, array_agg(a.attname::text order by a.attname) as columns, bool_and(c.confdeltype = 'c') as cascades
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and c.confrelid = 'users'::regclass group by 1 order by 1`)
    const referring = async () => Object.fromEntries(await Promise.all(references.map(async ({ table, columns }) => {
      const { rows } = await h.db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.join(columns.map(column => sql`${sql.identifier(column)} = ${user.id}`), sql` or `)}`)
      return [table, rows[0]!.n] as const
    })))

    const before = await referring()
    expect(Object.entries(before).filter(([, n]) => n === 0).map(([table]) => table)).toEqual([])
    expect((await remove(user)).status).toBe(204)
    const after = await referring()
    expect(Object.entries(after).filter(([, n]) => n > 0)).toEqual([])
    expect(references.filter(reference => !reference.cascades).map(reference => reference.table)).toEqual(['reports'])
    expect(await h.db.select({ reporterId: reports.reporterId }).from(reports)).toEqual([{ reporterId: null }])
    // Rows that belong to the account through another of its rows go with it.
    expect([await count(messages), await count(gardenLedger)]).toEqual([0, 0])
  })

  it('takes every row of theirs along and leaves everyone else’s', async () => {
    const [user, contact, bystander] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.photo(user, 2)
    await h.db.insert(profileDetails).values({ userId: user.id, revision: 1, education: 'Biology' })
    await h.db.insert(profileCustomizations).values({ userId: user.id, revision: 1 })
    await f.conversation(user, contact, [{ from: user, body: 'Hello' }, { from: contact, body: 'Hi' }])
    await f.connect(contact, bystander)
    expect((await remove(user)).status).toBe(204)
    for (const table of [profiles, profileInterests, profileDetails, profileCustomizations, photos, photoBytes]) {
      expect(await h.db.select().from(table).where(eq(table.userId, user.id))).toEqual([])
    }
    expect(await count(profiles)).toBe(2)
    expect(await count(photoBytes)).toBe(2)
    expect(await count(photos)).toBe(2)
    // The chat with the deleted account goes for both; the contact's other connection stays.
    expect(await count(connections)).toBe(1)
    expect(await count(conversations)).toBe(1)
    expect(await count(messages)).toBe(0)
  })

  it('removes their blocks in both directions and keeps the reports they filed and the ones about them', async () => {
    const [user, blocked, blocker, reporter] = [await f.onboarded(), await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.block(user, blocked)
    await f.block(blocker, user)
    const report = { requestId: crypto.randomUUID(), reason: 'Harassment', context: 'In chat.' }
    await h.db.insert(reports).values([{ ...report, reporterId: user.id, targetId: blocked.id }, { ...report, reporterId: reporter.id, targetId: user.id }])
    expect((await remove(user)).status).toBe(204)
    expect(await h.db.select().from(blocks)).toEqual([])
    const kept = await h.db.select({ reporterId: reports.reporterId, targetId: reports.targetId }).from(reports)
    expect(kept).toHaveLength(2)
    expect(kept).toContainEqual({ reporterId: null, targetId: blocked.id })
    expect(kept).toContainEqual({ reporterId: reporter.id, targetId: user.id })
  })

  it('tells the people whose lists lost them to refetch', async () => {
    const [user, contact, asked, asker, blocker, blocked, stranger] = await Promise.all(Array.from({ length: 7 }, () => f.onboarded()))
    await f.connect(user!, contact!)
    await f.request(user!, asked!)
    await f.request(asker!, user!)
    await f.block(blocker!, user!)
    await f.connect(user!, blocked!)
    await f.block(user!, blocked!)
    await f.connect(contact!, stranger!)
    const deleted = await recording.request('/api/account', { method: 'DELETE', headers: { Authorization: `Bearer ${user!.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE' }) })
    expect(deleted.status).toBe(204)
    expect(published).toEqual([[contact!.id, asked!.id, asker!.id, blocker!.id].sort()])
  })

  it('refuses anything but the typed confirmation and deletes nothing', async () => {
    const user = await f.onboarded()
    for (const body of [{ confirm: 'delete' }, { confirm: 'DELETE', userId: crypto.randomUUID() }, {}, { confirm: true }]) {
      const refused = await remove(user, body)
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    const empty = await h.app.request('/api/account', { method: 'DELETE', headers: { Authorization: `Bearer ${user.token}` } })
    expect(empty.status).toBe(400)
    expect((await account(user)).onboarded).toBe(true)
  })

  it('refuses a request without a session', async () => {
    const user = await f.onboarded()
    expect((await h.request('DELETE', '/api/account', { body: { confirm: 'DELETE' } })).status).toBe(401)
    expect(await profileRows(user)).toHaveLength(1)
  })

  it('allows five attempts an hour', async () => {
    const user = await f.onboarded()
    for (let attempt = 0; attempt < 5; attempt++) expect((await remove(user, { confirm: 'no' })).status).toBe(400)
    const refused = await remove(user)
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
    expect(await profileRows(user)).toHaveLength(1)
  })
})
