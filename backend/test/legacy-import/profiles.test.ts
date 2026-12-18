import { createHash } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { photoGalleries, photos } from '../../src/photos/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../../src/profile/schema.js'
import { settings } from '../../src/settings/schema.js'
import { createHarness } from '../harness.js'
import { OLD_PASSWORD, createLegacy, oldJpeg } from './legacy.js'

const h = createHarness()
const legacy = createLegacy()

async function signIn(email: string) {
  const signedIn = await h.request('POST', '/api/auth/sign-in/email', { body: { email: email.toLowerCase(), password: OLD_PASSWORD } })
  expect(signedIn.status).toBe(200)
  return signedIn.headers.get('set-auth-token')!
}

describe('the legacy import: profiles', () => {
  it('takes the names from account_profiles, trimmed, and the birthday and city from profiles', async () => {
    const member = await legacy.oldMember({}, { location_city: '  Port Jefferson ' })
    await legacy.query('update public.account_profiles set username = $2, display_name = $3, bio = $4, created_at = $5, updated_at = $6 where id = $1',
      [member.id, ' Ada_L ', ' Ada  ', 'Likes engines.', new Date('2026-09-05T00:00:00Z'), new Date('2026-09-06T00:00:00Z')])
    await legacy.query('update public.profiles set username = $2, display_name = $3 where id = $1', [member.id, 'stale', 'Stale'])
    await legacy.run()

    const [profile] = await h.db.select().from(profiles).where(eq(profiles.userId, member.id))
    expect(profile).toMatchObject({ username: 'Ada_L', displayName: 'Ada', bio: 'Likes engines.', birthdate: '2000-03-04', city: 'Port Jefferson' })
    expect(profile!.createdAt.toISOString()).toBe('2026-09-05T00:00:00.000Z')
    const account = await h.request('GET', '/api/account', { token: await signIn(member.email) })
    expect(account.body).toMatchObject({ onboarded: true, profile: { username: 'Ada_L', displayName: 'Ada' } })
  })

  it('takes everything from profiles when there is no account_profiles row, and leaves the user not onboarded without a birthday', async () => {
    const user = await legacy.oldUser()
    await legacy.insert('public.profiles', { id: user.id, username: 'early', display_name: 'Early Bird', location_city: ' ', created_at: null })
    await legacy.run()

    const [profile] = await h.db.select().from(profiles).where(eq(profiles.userId, user.id))
    expect(profile).toMatchObject({ username: 'early', displayName: 'Early Bird', birthdate: null, city: null })
    expect(profile!.createdAt.toISOString()).toBe('2026-09-01T09:00:00.123Z')
    expect((await h.request('GET', '/api/account', { token: await signIn(user.email) })).body).toMatchObject({ onboarded: false })
  })

  it('reports a profile the new checks refuse, and one whose username another has in another case', async () => {
    const blank = await legacy.oldUser()
    await legacy.insert('public.profiles', { id: blank.id, username: 'blank', display_name: '   ' })
    const wordy = await legacy.oldUser()
    await legacy.insert('public.profiles', { id: wordy.id, username: 'wordy', display_name: 'Wordy', bio: 'x'.repeat(1001) })
    const first = await legacy.oldMember()
    await legacy.query('update public.account_profiles set username = $2 where id = $1', [first.id, 'Sam'])
    const second = await legacy.oldUser()
    await legacy.insert('public.profiles', { id: second.id, username: 'sam', display_name: 'Sam Two' })
    const report = await legacy.run()

    expect(report.decisions).toEqual(expect.arrayContaining([
      { table: 'profiles', row: blank.id, reason: 'the name is empty or longer than 120 characters' },
      { table: 'profiles', row: wordy.id, reason: 'the bio is longer than 1000 characters' },
      { table: 'profiles', row: first.id, reason: 'another user has the same username in another case' },
      { table: 'profiles', row: second.id, reason: 'another user has the same username in another case' },
    ]))
    expect(await h.db.$count(profiles)).toBe(0)
  })

  it('carries interests trimmed and in their old order, without duplicates or over-long labels', async () => {
    const member = await legacy.oldMember()
    for (const text of ['Coffee', ' Chess ', 'Chess', 'x'.repeat(121), 'Art']) await legacy.insert('public.user_interests', { profile_id: member.id, text })
    await legacy.insert('public.user_interests', { profile_id: null, text: 'orphan' })
    const report = await legacy.run()

    const rows = await h.db.select().from(profileInterests).orderBy(asc(profileInterests.id))
    expect(rows.map(row => row.label)).toEqual(['Coffee', 'Chess', 'Art'])
    expect(Object.fromEntries(report.steps.find(step => step.to === 'profile_interests')!.skipped)).toEqual({
      'longer than 120 characters: never counted as an interest': 1,
      'the same label as an older interest of the user': 1,
    })
  })

  it('turns the details and customization documents into columns', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('public.profile_details', {
      user_id: member.id,
      revision: 3,
      facts: { education: 'Stony Brook', occupation: 'Student', languages: ['English', 'Korean'], visibility: { education: true, occupation: false, languages: true } },
    })
    await legacy.insert('public.profile_customization', {
      user_id: member.id,
      revision: 2,
      customization: { interestOrder: ['Art'], audiences: { education: 'friends', occupation: 'both', languages: 'dating' }, gardenItem: 'fern', datingBio: 'Swipe kindly.' },
    })
    await legacy.run()

    expect((await h.db.select().from(profileDetails))[0]).toEqual({
      userId: member.id, revision: 3, education: 'Stony Brook', occupation: 'Student', languages: ['English', 'Korean'],
      showEducation: true, showOccupation: false, showLanguages: true,
    })
    expect((await h.db.select().from(profileCustomizations))[0]).toMatchObject({
      userId: member.id, revision: 2, interestOrder: ['Art'], educationAudience: 'friends', occupationAudience: 'both',
      languagesAudience: 'dating', gardenItem: 'fern', prompts: [], datingBio: 'Swipe kindly.',
    })
  })
})

describe('the legacy import: settings', () => {
  it('combines the two old settings rows', async () => {
    const member = await legacy.oldMember()
    await legacy.query('update public.account_settings set settings = $2 where user_id = $1', [member.id, { notifications: false, availability: false, discoverable: true, location: true }])
    await legacy.insert('public.detailed_settings', { user_id: member.id, revision: 4, settings: { messages: true, plans: true, matches: true, friendsDiscovery: false, datingDiscovery: true } })
    await legacy.run()

    expect((await h.db.select().from(settings))[0]).toMatchObject({
      revision: 4, notifications: false, availability: false, discoverable: true, location: true,
      messages: true, matches: true, friendsDiscovery: false, datingDiscovery: true,
    })
  })

  it('keeps hidden whoever the old rules hid, and gives a user with nothing the defaults', async () => {
    const noSettings = await legacy.oldUser()
    await legacy.insert('public.profiles', { id: noSettings.id, username: 'quiet', display_name: 'Quiet' })
    const unreadable = await legacy.oldMember()
    await legacy.query('update public.account_settings set settings = $2 where user_id = $1', [unreadable.id, { notifications: true }])
    const inactive = await legacy.oldMember({}, { is_active: false })
    const bare = await legacy.oldUser()
    await legacy.run()

    const of = async (id: string) => (await h.db.select().from(settings).where(eq(settings.userId, id)))[0]
    expect(await of(noSettings.id)).toMatchObject({ revision: 1, notifications: false, discoverable: false, location: false, availability: true })
    expect(await of(unreadable.id)).toMatchObject({ notifications: false, discoverable: false, location: false })
    expect(await of(inactive.id)).toMatchObject({ notifications: true, discoverable: false })
    expect(await of(bare.id)).toBeUndefined()
  })
})

describe('the legacy import: photos', () => {
  it('copies every image byte for byte, in order, with its caption, and serves it', async () => {
    const member = await legacy.oldMember()
    const primary = await oldJpeg({ width: 300, height: 400 })
    const extra = await oldJpeg({ red: 20, width: 512, height: 512 })
    await legacy.insert('photo_private.photos', { user_id: member.id, revision: 7, jpeg: primary, extra_jpegs: [extra], updated_at: new Date('2026-10-01T00:00:00Z') })
    await legacy.insert('photo_private.captions', { user_id: member.id, image_sha: createHash('sha256').update(extra).digest(), caption: 'At the beach' })
    await legacy.run()

    expect((await h.db.select().from(photoGalleries))[0]).toMatchObject({ userId: member.id, revision: 7 })
    const rows = await h.db.select().from(photos).orderBy(asc(photos.position))
    expect(rows.map(({ position, contentType, byteSize, width, height, caption }) => ({ position, contentType, byteSize, width, height, caption }))).toEqual([
      { position: 1, contentType: 'image/jpeg', byteSize: primary.length, width: 300, height: 400, caption: null },
      { position: 2, contentType: 'image/jpeg', byteSize: extra.length, width: 512, height: 512, caption: 'At the beach' },
    ])
    const token = await signIn(member.email)
    for (const [row, image] of [[rows[0]!, primary], [rows[1]!, extra]] as const) {
      const served = await h.app.request(`/api/photos/${row.id}`, { headers: { Authorization: `Bearer ${token}` } })
      expect(served.status).toBe(200)
      expect(Buffer.from(await served.arrayBuffer()).equals(image)).toBe(true)
    }
  })

  it('keeps a gallery whose photos were all removed, with no photos', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('photo_private.photos', { user_id: member.id, revision: 2, jpeg: null })
    await legacy.run()
    expect(await h.db.$count(photoGalleries)).toBe(1)
    expect(await h.db.$count(photos)).toBe(0)
  })

  it('reports a gallery with an image the old API would not have stored, and copies none of it', async () => {
    const progressive = await legacy.oldMember()
    await legacy.insert('photo_private.photos', { user_id: progressive.id, revision: 1, jpeg: await oldJpeg(), extra_jpegs: [await oldJpeg({ progressive: true })] })
    const large = await legacy.oldMember()
    await legacy.insert('photo_private.photos', { user_id: large.id, revision: 1, jpeg: await oldJpeg({ width: 800, height: 600 }) })
    const report = await legacy.run()

    expect(report.decisions).toEqual(expect.arrayContaining([
      { table: 'photo_private.photos', row: progressive.id, reason: 'photo 2 is a progressive JPEG, outside what the old API stored' },
      { table: 'photo_private.photos', row: large.id, reason: 'photo 1 is 800×600 pixels, over 512, outside what the old API stored' },
    ]))
    expect(await h.db.$count(photoGalleries)).toBe(0)
    expect(await h.db.$count(photos)).toBe(0)
  })
})
