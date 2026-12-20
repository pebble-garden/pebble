import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { accounts, users } from '../../src/auth/schema.js'
import { blocks } from '../../src/blocks/schema.js'
import { photos } from '../../src/photos/schema.js'
import { profiles } from '../../src/profile/schema.js'
import { ImportRefused, importLegacy } from '../../tools/legacy-import/import.js'
import { testDatabaseUrl } from '../db-url.js'
import { createHarness } from '../harness.js'
import { OLD_PASSWORD, createLegacy, oldJpeg } from './legacy.js'

const h = createHarness()
const legacy = createLegacy()

const signIn = (email: string, password = OLD_PASSWORD) => h.request('POST', '/api/auth/sign-in/email', { body: { email, password } })

describe('the legacy import: accounts', () => {
  it('carries a user over with their id, address, times and bcrypt password, and they sign in with it', async () => {
    const old = await legacy.oldUser({ email: 'Ada.Lovelace@Example.edu' })
    const report = await legacy.run()

    const [user] = await h.db.select().from(users).where(eq(users.id, old.id))
    expect(user).toMatchObject({ email: 'ada.lovelace@example.edu', emailVerified: true, name: '', image: null, bannedUntil: null })
    // Milliseconds only: the microseconds of the old value are dropped.
    expect(user!.createdAt.toISOString()).toBe('2026-09-01T09:00:00.123Z')
    expect(user!.updatedAt.toISOString()).toBe('2026-09-02T09:00:00.000Z')
    const [credential] = await h.db.select().from(accounts).where(eq(accounts.userId, old.id))
    expect(credential).toMatchObject({ providerId: 'credential', accountId: old.id, password: old.encrypted_password })

    const signedIn = await signIn('ada.lovelace@example.edu')
    expect(signedIn.status).toBe(200)
    const account = await h.request('GET', '/api/account', { token: signedIn.headers.get('set-auth-token')! })
    expect(account.status).toBe(200)
    expect(account.body).toMatchObject({ onboarded: false, profile: null })
    expect((await signIn('ada.lovelace@example.edu', 'not-the-password')).status).toBe(401)
    expect(report.checks.map(check => check.name)).toContain('password hashes')
  })

  it('leaves out deleted and anonymous users and those without an address, with what names them', async () => {
    const kept = await legacy.oldUser()
    const deleted = await legacy.oldUser({ deleted_at: new Date() })
    await legacy.oldUser({ is_anonymous: true, email: null, encrypted_password: null })
    await legacy.oldUser({ email: null })
    await legacy.insert('public.blocks', { blocker_id: kept.id, blocked_id: deleted.id })

    const report = await legacy.run()

    expect((await h.db.select({ id: users.id }).from(users)).map(row => row.id)).toEqual([kept.id])
    expect(await h.db.$count(blocks)).toBe(0)
    const step = report.steps.find(step => step.to === 'users')!
    expect(step).toMatchObject({ read: 4, written: 1 })
    expect(Object.fromEntries(step.skipped)).toEqual({ 'deleted': 1, 'anonymous': 1, 'no email address': 1 })
  })

  it('turns an endless ban into the last day of 9999 and keeps a ban that ends', async () => {
    const forever = await legacy.oldUser({ banned_until: 'infinity' })
    const until = await legacy.oldUser({ banned_until: new Date('2030-01-01T00:00:00Z') })
    const lifted = await legacy.oldUser({ banned_until: '-infinity' })
    await legacy.run()

    const banOf = async (id: string) => (await h.db.select({ bannedUntil: users.bannedUntil }).from(users).where(eq(users.id, id)))[0]!.bannedUntil
    expect((await banOf(forever.id))!.toISOString()).toBe('9999-12-31T00:00:00.000Z')
    expect((await banOf(until.id))!.toISOString()).toBe('2030-01-01T00:00:00.000Z')
    expect(await banOf(lifted.id)).toBeNull()
    expect((await signIn(forever.email.toLowerCase())).status).toBe(403)
  })

  it('makes a Google identity a Google account, and an email identity or an empty password none', async () => {
    const google = await legacy.oldUser({ encrypted_password: '' })
    await legacy.insert('auth.identities', { user_id: google.id, provider: 'google', provider_id: '110566902695308294812', created_at: new Date('2026-09-03T00:00:00Z'), updated_at: new Date('2026-09-04T00:00:00Z') })
    await legacy.insert('auth.identities', { user_id: google.id, provider: 'email', provider_id: google.id })
    const report = await legacy.run()

    const rows = await h.db.select().from(accounts).where(eq(accounts.userId, google.id))
    expect(rows).toEqual([expect.objectContaining({ providerId: 'google', accountId: '110566902695308294812', password: null, accessToken: null, scope: null })])
    expect(rows[0]!.createdAt.toISOString()).toBe('2026-09-03T00:00:00.000Z')
    expect(Object.fromEntries(report.steps.find(step => step.to === 'accounts (credential)')!.skipped)).toEqual({ 'no password: signs in with Google, or sets one through "forgot password"': 1 })
  })

  it('reports users whose addresses differ only in case, and a hash that is not bcrypt, and still commits the rest', async () => {
    const first = await legacy.oldUser({ email: 'twin@example.edu' })
    const second = await legacy.oldUser({ email: 'Twin@example.edu' })
    const odd = await legacy.oldUser({ encrypted_password: 'md5$abcdef' })
    const report = await legacy.run()

    expect(report.decisions).toEqual(expect.arrayContaining([
      { table: 'auth.users', row: first.id, reason: 'another user has the same address in another case' },
      { table: 'auth.users', row: second.id, reason: 'another user has the same address in another case' },
      { table: 'auth.users', row: odd.id, reason: 'the password hash is not bcrypt' },
    ]))
    expect((await h.db.select({ id: users.id }).from(users)).map(row => row.id)).toEqual([odd.id])
    expect(await h.db.$count(accounts)).toBe(0)
    expect(report.format()).not.toContain('md5$abcdef')
  })
})

describe('the legacy import: running it', () => {
  it('refuses a database that already has a user, and writes nothing', async () => {
    await legacy.oldUser()
    await h.user()
    await expect(legacy.run()).rejects.toThrow(ImportRefused)
    expect(await h.db.$count(users)).toBe(1)
  })

  it('refuses a database the migrations have not built', async () => {
    await expect(importLegacy({ from: legacy.url(), to: legacy.url() })).rejects.toThrow(/missing migrations/)
  })

  it('leaves nothing behind when a row cannot be written', async () => {
    await legacy.oldMember()
    const broken = await legacy.oldUser()
    // The old database checked this through a function; the new table refuses an intent it does not know.
    await legacy.insert('public.dating_owner_aggregates', {
      user_id: broken.id,
      profile_revision: 1,
      search_revision: 1,
      profile: { gender: '', sexuality: '', intent: 'Pen pals', style: '', heightInches: null, visibility: { gender: false, sexuality: false, height: false }, clarifiedTargets: [], enabled: false },
      search: 'null',
    })
    await expect(legacy.run()).rejects.toThrow()
    expect(await h.db.$count(users)).toBe(0)
    expect(await h.db.$count(profiles)).toBe(0)
  })

  it('reads the old database without changing it', async () => {
    await legacy.oldMember()
    const before = await legacy.query('select count(*)::int as n from auth.users')
    await legacy.run()
    expect(await legacy.query('select count(*)::int as n from auth.users')).toEqual(before)
  })

  it('gives the same rows, ids included, when run again into an empty database', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('photo_private.photos', { user_id: member.id, revision: 1, jpeg: await oldJpeg(), extra_jpegs: [await oldJpeg({ red: 10 })] })
    await legacy.insert('auth.identities', { user_id: member.id, provider: 'google', provider_id: 'google-subject' })

    const tables = sql`select (select json_agg(a order by id) from accounts a) as accounts, (select json_agg(p order by id) from photos p) as photos`
    await legacy.run()
    const first = (await h.db.execute(tables)).rows
    await h.db.execute(sql`truncate users cascade`)
    await legacy.run()
    expect((await h.db.execute(tables)).rows).toEqual(first)
    expect(await h.db.$count(photos)).toBe(2)
    expect(await importLegacy({ from: legacy.url(), to: testDatabaseUrl() }).catch(error => error)).toBeInstanceOf(ImportRefused)
  })
})
