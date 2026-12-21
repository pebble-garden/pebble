import { and, eq, ne, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { profiles } from '../../src/profile/schema.js'
import { PersonSchema } from '../../../shared/api.js'
import { photos } from '../../src/photos/schema.js'
import { mayViewProfile, profileAudience, visibleName, visiblePhotoId } from '../../src/rules/audience.js'
import { CAMPUS, createFixtures, milesNorth } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('who may see a profile', () => {
  it('is its owner', async () => {
    const a = await f.onboarded()
    expect(await mayViewProfile(h.db, a.id, a.id)).toBe(true)
  })

  it('is a contact, even one who no longer takes part in discovery', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await f.connect(a, b)
    expect(await mayViewProfile(h.db, a.id, b.id)).toBe(true)
    expect(await mayViewProfile(h.db, b.id, a.id)).toBe(true)
  })

  it('is either side of a waiting request while both are discoverable', async () => {
    const [a, b] = [await f.friend(), await f.friend({ at: milesNorth(CAMPUS, 30) })]
    await f.request(a, b)
    expect(await mayViewProfile(h.db, a.id, b.id)).toBe(true)
    expect(await mayViewProfile(h.db, b.id, a.id)).toBe(true)
    await f.saveSettings(b, { discoverable: false })
    expect(await mayViewProfile(h.db, a.id, b.id)).toBe(false)
    expect(await mayViewProfile(h.db, b.id, a.id)).toBe(false)
  })

  it('is a stranger Friends may show the person to', async () => {
    const [a, b] = [await f.friend(), await f.friend()]
    expect(await mayViewProfile(h.db, a.id, b.id)).toBe(true)
    expect(await mayViewProfile(h.db, b.id, a.id)).toBe(true)
  })

  it('is a stranger Dating may show the person to', async () => {
    const [a, b] = [await f.dater(), await f.dater()]
    expect(await mayViewProfile(h.db, a.id, b.id)).toBe(true)
  })

  it('is not a stranger out of reach, in the other mode, undiscoverable or not taking part', async () => {
    const [a, far, dater, hidden, plain] = [
      await f.friend({ radiusMiles: 5 }), await f.friend({ at: milesNorth(CAMPUS, 30) }), await f.dater(), await f.friend(), await f.onboarded(),
    ]
    await f.saveSettings(hidden, { discoverable: false })
    for (const other of [far, dater, hidden, plain]) {
      expect(await mayViewProfile(h.db, a.id, other.id)).toBe(false)
      expect(await mayViewProfile(h.db, other.id, a.id)).toBe(false)
    }
  })

  it('is nobody across a block', async () => {
    const [a, contact, requester, candidate] = [await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    await f.connect(a, contact)
    await f.request(requester, a)
    await f.block(a, contact)
    await f.block(requester, a)
    await f.block(candidate, a)
    for (const other of [contact, requester, candidate]) {
      expect(await mayViewProfile(h.db, a.id, other.id)).toBe(false)
      expect(await mayViewProfile(h.db, other.id, a.id)).toBe(false)
    }
  })

  it('filters a listing of people', async () => {
    const [viewer, contact, candidate, stranger] = [await f.onboarded(), await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.inFriends(viewer)
    await f.inFriends(candidate)
    await f.connect(viewer, contact)
    const visible = await h.db.select({ id: profiles.userId }).from(profiles).where(and(ne(profiles.userId, viewer.id), profileAudience(viewer.id, profiles.userId)))
    expect(visible.map(row => row.id).sort()).toEqual([contact.id, candidate.id].sort())
    expect(visible.map(row => row.id)).not.toContain(stranger.id)
  })
})

describe('a person in a listing', () => {
  it('has a name and a photo for those who may see the profile', { timeout: 30000 }, async () => {
    const viewer = await f.friend()
    const [contact, shownByFriends, blocked, plain] = [await f.onboarded(), await f.friend(), await f.onboarded(), await f.onboarded()]
    await f.connect(viewer, contact)
    await f.connect(viewer, blocked)
    await f.block(blocked, viewer)

    const query = h.db.select({
      id: profiles.userId, displayName: visibleName(viewer.id, profiles.userId), photoId: visiblePhotoId(viewer.id, profiles.userId),
    }).from(profiles).where(ne(profiles.userId, viewer.id))
    await h.db.transaction(async tx => {
      for (const mode of ['default', 'no-jit', 'stats']) {
        if (mode === 'no-jit') await tx.execute(sql`set local jit = off`)
        if (mode === 'stats') {
          await tx.execute(sql`set local jit = default`)
          await tx.execute(sql`analyze profiles`)
        }
        const result = await tx.execute(sql`explain (analyze, format json) ${query}`)
        const [plan] = result.rows[0]!['QUERY PLAN'] as Record<string, unknown>[]
        console.log('Audience timing', mode, JSON.stringify({ ...plan, Plan: undefined }))
      }
    })
    const people = await query
    const byId = new Map(people.map(person => [person.id, PersonSchema.parse(person)]))
    const primary = async (userId: string) => (await h.db.select({ id: photos.id }).from(photos).where(eq(photos.userId, userId)))[0]!.id

    expect(byId.get(contact.id)).toEqual({ id: contact.id, displayName: `User ${contact.id.slice(0, 8)}`, photoId: await primary(contact.id) })
    expect(byId.get(shownByFriends.id)).toEqual({ id: shownByFriends.id, displayName: `User ${shownByFriends.id.slice(0, 8)}`, photoId: await primary(shownByFriends.id) })
    expect(byId.get(blocked.id)).toEqual({ id: blocked.id, displayName: null, photoId: null })
    expect(byId.get(plain.id)).toEqual({ id: plain.id, displayName: null, photoId: null })
  })

  it('has no photo when the person has none, and only ever the primary one', async () => {
    const [viewer, noPhoto, twoPhotos] = [await f.onboarded(), await f.onboarded({ photo: false }), await f.onboarded()]
    await f.connect(viewer, noPhoto)
    await f.connect(viewer, twoPhotos)
    await f.photo(twoPhotos, 2)
    const [first] = await h.db.select({ id: photos.id }).from(photos).where(and(eq(photos.userId, twoPhotos.id), eq(photos.position, 1)))
    const rows = await h.db.select({ id: profiles.userId, photoId: visiblePhotoId(viewer.id, profiles.userId) }).from(profiles).where(ne(profiles.userId, viewer.id))
    expect(Object.fromEntries(rows.map(row => [row.id, row.photoId]))).toEqual({ [noPhoto.id]: null, [twoPhotos.id]: first!.id })
  })
})
