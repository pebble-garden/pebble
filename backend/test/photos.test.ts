import { asc, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vitest'
import { ErrorResponseSchema } from '../../shared/api.js'
import { GallerySchema } from '../../shared/photos.js'
import { createApp } from '../src/app.js'
import { users } from '../src/auth/schema.js'
import * as schema from '../src/db/schema.js'
import { rateLimits } from '../src/http/schema.js'
import { processPhoto } from '../src/photos/image.js'
import { photoBytes, photoGalleries, photos } from '../src/photos/schema.js'
import { createFixtures, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

type Format = 'jpeg' | 'png' | 'webp'
const picture = (width = 64, height = 48, format: Format = 'jpeg', shade = 120) =>
  sharp({ create: { width, height, channels: 3, background: { r: shade, g: 90, b: 40 } } })[format]().toBuffer()

async function upload(user: TestUser, image: Uint8Array, options: { expectedRevision: number, requestId?: string, replaces?: string, type?: string | null }) {
  const params = new URLSearchParams({ expectedRevision: String(options.expectedRevision), requestId: options.requestId ?? crypto.randomUUID() })
  if (options.replaces) params.set('replaces', options.replaces)
  const headers: Record<string, string> = { Authorization: `Bearer ${user.token}` }
  if (options.type !== null) headers['Content-Type'] = options.type ?? 'image/jpeg'
  const response = await h.app.request(`/api/photos?${params}`, { method: 'POST', headers, body: image })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

const change = (user: TestUser, body: Record<string, unknown>) =>
  h.request('PATCH', '/api/photos', { token: user.token, body: { requestId: crypto.randomUUID(), ...body } })
const gallery = async (user: TestUser) => (await h.request('GET', '/api/photos', { token: user.token })).body
const load = (viewer: TestUser | null, photoId: string) =>
  h.app.request(`/api/photos/${photoId}`, viewer ? { headers: { Authorization: `Bearer ${viewer.token}` } } : {})

const rows = (user: TestUser) => h.db.select().from(photos).where(eq(photos.userId, user.id)).orderBy(asc(photos.position))
const byteIds = async (user: TestUser) =>
  (await h.db.select({ id: photoBytes.photoId }).from(photoBytes).where(eq(photoBytes.userId, user.id))).map(row => row.id).sort()

/** Every stored photo has its bytes and no bytes are left without a photo. */
async function expectWhole(user: TestUser) {
  expect((await rows(user)).map(row => row.id).sort()).toEqual(await byteIds(user))
}

/** A gallery of fixture photos, in order. Its revision equals the number of photos. */
async function withPhotos(count: number) {
  const user = await h.user()
  const ids: string[] = []
  for (let position = 1; position <= count; position++) ids.push((await f.photo(user, position)).id)
  return { user, ids }
}

describe('GET /api/photos', () => {
  it('gives a user who has no photos an empty gallery at revision 0, and writes nothing', async () => {
    const user = await h.user()
    const read = await h.request('GET', '/api/photos', { token: user.token })
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ revision: 0, photos: [] })
    expect(await h.db.select().from(photoGalleries)).toEqual([])
  })

  it('lists the photos in order with their captions', async () => {
    const { user, ids } = await withPhotos(3)
    await h.db.update(photos).set({ caption: 'Second' }).where(eq(photos.id, ids[1]!))
    const read = await gallery(user)
    expect(GallerySchema.parse(read)).toEqual({ revision: 3, photos: [{ id: ids[0], caption: null }, { id: ids[1], caption: 'Second' }, { id: ids[2], caption: null }] })
  })

  it('refuses a request without a session', async () => {
    const read = await h.request('GET', '/api/photos')
    expect(read.status).toBe(401)
    expect(read.body.error.code).toBe('unauthenticated')
  })
})

describe('POST /api/photos', () => {
  it('stores the first photo with its bytes and moves the revision to 1', async () => {
    const user = await h.user()
    const added = await upload(user, await picture(), { expectedRevision: 0 })
    expect(added.status).toBe(201)
    expect(added.body).toEqual({ revision: 1, photos: [{ id: expect.any(String), caption: null }] })
    expect(await gallery(user)).toEqual(added.body)
    const [row] = await rows(user)
    expect(row).toMatchObject({ id: added.body.photos[0].id, position: 1, contentType: 'image/jpeg', width: 64, height: 48, caption: null })
    const [stored] = await h.db.select().from(photoBytes).where(eq(photoBytes.photoId, row!.id))
    expect(stored!.userId).toBe(user.id)
    expect(stored!.bytes.length).toBe(row!.byteSize)
  })

  it('adds later photos after the ones that are there', async () => {
    const user = await h.user()
    const first = await upload(user, await picture(), { expectedRevision: 0 })
    const second = await upload(user, await picture(40, 40, 'jpeg', 10), { expectedRevision: 1 })
    expect(second.body.revision).toBe(2)
    expect(second.body.photos.map((photo: { id: string }) => photo.id)).toEqual([first.body.photos[0].id, second.body.photos[1].id])
    expect((await rows(user)).map(row => row.position)).toEqual([1, 2])
    await expectWhole(user)
  })

  it('stores a JPEG that fits in 512 by 512, upright and without the camera’s metadata', async () => {
    const user = await h.user()
    // 1600 wide and 800 high as stored, to be shown turned a quarter: 800 wide and 1600 high.
    const sideways = await sharp({ create: { width: 1600, height: 800, channels: 3, background: '#336699' } })
      .withExif({ IFD0: { Copyright: 'someone', Model: 'a camera' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect((await sharp(sideways).metadata()).orientation).toBe(6)
    const added = await upload(user, sideways, { expectedRevision: 0 })
    expect(added.status).toBe(201)
    const served = Buffer.from(await (await load(user, added.body.photos[0].id)).arrayBuffer())
    const metadata = await sharp(served).metadata()
    expect(metadata).toMatchObject({ format: 'jpeg', width: 256, height: 512, space: 'srgb', isProgressive: false })
    expect(metadata.exif).toBeUndefined()
    expect(metadata.orientation).toBeUndefined()
    expect((await rows(user))[0]).toMatchObject({ width: 256, height: 512, byteSize: served.length })
  })

  it('takes PNG and WebP, lays transparency over the app background, and never enlarges', async () => {
    const user = await h.user()
    const clear = await sharp({ create: { width: 30, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
    const first = await upload(user, clear, { expectedRevision: 0, type: 'image/png' })
    expect(first.status).toBe(201)
    const stored = sharp(Buffer.from(await (await load(user, first.body.photos[0].id)).arrayBuffer()))
    expect(await stored.metadata()).toMatchObject({ format: 'jpeg', width: 30, height: 20, hasAlpha: false })
    const { data } = await stored.raw().toBuffer({ resolveWithObject: true })
    // #FAFBF7, give or take what JPEG does to a flat colour.
    expect(Math.abs(data[0]! - 0xfa) + Math.abs(data[1]! - 0xfb) + Math.abs(data[2]! - 0xf7)).toBeLessThan(6)

    const second = await upload(user, await picture(20, 20, 'webp'), { expectedRevision: 1, type: 'image/webp' })
    expect(second.status).toBe(201)
    expect((await rows(user))[1]).toMatchObject({ contentType: 'image/jpeg', width: 20, height: 20 })
  })

  it('refuses what is not a still JPEG, PNG or WebP of a size it can decode, and stores nothing', async () => {
    const user = await h.user()
    const jpeg = await picture()
    const refusals: [string, Uint8Array, string | null, string][] = [
      ['another content type', jpeg, 'image/gif', 'unsupported_photo'],
      ['no content type', jpeg, null, 'unsupported_photo'],
      ['bytes that are no image', Buffer.from('this is not a photo at all'), 'image/jpeg', 'unsupported_photo'],
      ['an empty body', Buffer.alloc(0), 'image/jpeg', 'unsupported_photo'],
      ['a GIF sent as a JPEG', await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).gif().toBuffer(), 'image/jpeg', 'unsupported_photo'],
      ['a cut-off JPEG', jpeg.subarray(0, jpeg.length / 2), 'image/jpeg', 'photo_unreadable'],
      ['more than 16 megapixels', await picture(4001, 4001, 'png'), 'image/png', 'photo_unreadable'],
      ['an animation', await sharp([await picture(16, 16, 'png', 10), await picture(16, 16, 'png', 200)], { join: { animated: true } }).webp().toBuffer(), 'image/webp', 'unsupported_photo'],
    ]
    for (const [what, image, type, code] of refusals) {
      const refused = await upload(user, image, { expectedRevision: 0, type })
      expect([what, refused.status, refused.body.error.code]).toEqual([what, 400, code])
    }
    expect(await gallery(user)).toEqual({ revision: 0, photos: [] })
    expect(await byteIds(user)).toEqual([])
  })

  it('refuses a body over 5 MB', async () => {
    const user = await h.user()
    const refused = await upload(user, Buffer.alloc(5 * 1024 * 1024 + 1, 1), { expectedRevision: 0 })
    expect(refused.status).toBe(413)
    expect(refused.body.error.code).toBe('payload_too_large')
  })

  it('refuses a request whose query is not what the route takes', async () => {
    const user = await h.user()
    const image = await picture()
    const post = async (query: string) => {
      const response = await h.app.request(`/api/photos?${query}`, { method: 'POST', headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'image/jpeg' }, body: image })
      return { status: response.status, code: ErrorResponseSchema.parse(await response.json()).error.code }
    }
    const requestId = crypto.randomUUID()
    expect(await post(`requestId=${requestId}`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=0`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=-1&requestId=${requestId}`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=1e2&requestId=${requestId}`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=0&requestId=nope`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=0&requestId=${requestId}&replaces=first`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await post(`expectedRevision=0&requestId=${requestId}&position=1`)).toEqual({ status: 400, code: 'invalid_request' })
    expect(await gallery(user)).toEqual({ revision: 0, photos: [] })
  })

  it('refuses an upload made against an older revision and stores nothing', async () => {
    const { user } = await withPhotos(1)
    const refused = await upload(user, await picture(), { expectedRevision: 0 })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await gallery(user)).photos).toHaveLength(1)
    await expectWhole(user)
  })

  it('refuses a fifth photo', async () => {
    const { user, ids } = await withPhotos(4)
    const refused = await upload(user, await picture(), { expectedRevision: 4 })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('gallery_full')
    expect((await gallery(user)).photos.map((photo: { id: string }) => photo.id)).toEqual(ids)
    await expectWhole(user)
  })

  it('answers a repeated request with the gallery as it is and stores the photo once', async () => {
    const user = await h.user()
    const image = await picture()
    const requestId = crypto.randomUUID()
    const first = await upload(user, image, { expectedRevision: 0, requestId })
    const again = await upload(user, image, { expectedRevision: 0, requestId })
    expect(again.status).toBe(201)
    expect(again.body).toEqual(first.body)
    expect(await rows(user)).toHaveLength(1)
    await expectWhole(user)
  })

  it('refuses a request id that was used for another image', async () => {
    const user = await h.user()
    const requestId = crypto.randomUUID()
    await upload(user, await picture(), { expectedRevision: 0, requestId })
    const refused = await upload(user, await picture(32, 32, 'jpeg', 5), { expectedRevision: 0, requestId })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('request_conflict')
    expect(await rows(user)).toHaveLength(1)
  })

  it('lets one of two uploads made against the same revision through', async () => {
    const user = await h.user()
    const [one, two] = await Promise.all([
      upload(user, await picture(), { expectedRevision: 0 }),
      upload(user, await picture(32, 32, 'jpeg', 5), { expectedRevision: 0 }),
    ])
    expect([one.status, two.status].sort()).toEqual([201, 409])
    expect(await gallery(user)).toMatchObject({ revision: 1, photos: [{}] })
    await expectWhole(user)
  })

  it('stores one photo when the same request arrives twice at once', async () => {
    const user = await h.user()
    const image = await picture()
    const requestId = crypto.randomUUID()
    const answers = await Promise.all([upload(user, image, { expectedRevision: 0, requestId }), upload(user, image, { expectedRevision: 0, requestId })])
    expect(answers.map(answer => answer.status)).toEqual([201, 201])
    expect(answers[0]!.body).toEqual(answers[1]!.body)
    expect(await rows(user)).toHaveLength(1)
    await expectWhole(user)
  })

  it('puts a photo in the place of another, whose bytes and caption go', async () => {
    const { user, ids } = await withPhotos(3)
    await h.db.update(photos).set({ caption: 'Old one' }).where(eq(photos.id, ids[1]!))
    const replaced = await upload(user, await picture(), { expectedRevision: 3, replaces: ids[1] })
    expect(replaced.status).toBe(201)
    expect(replaced.body.revision).toBe(4)
    const now = replaced.body.photos.map((photo: { id: string }) => photo.id)
    expect([now[0], now[2]]).toEqual([ids[0], ids[2]])
    expect(now[1]).not.toBe(ids[1])
    expect(replaced.body.photos[1].caption).toBeNull()
    expect(await byteIds(user)).not.toContain(ids[1])
    expect((await load(user, ids[1]!)).status).toBe(404)
    await expectWhole(user)
  })

  it('replaces a photo in a full gallery', async () => {
    const { user, ids } = await withPhotos(4)
    const replaced = await upload(user, await picture(), { expectedRevision: 4, replaces: ids[0] })
    expect(replaced.status).toBe(201)
    expect(replaced.body.photos).toHaveLength(4)
    expect((await rows(user)).map(row => row.position)).toEqual([1, 2, 3, 4])
    await expectWhole(user)
  })

  it('refuses to replace a photo that is not in the user’s gallery', async () => {
    const { user } = await withPhotos(1)
    const other = await withPhotos(1)
    for (const replaces of [other.ids[0]!, crypto.randomUUID()]) {
      const refused = await upload(user, await picture(), { expectedRevision: 1, replaces })
      expect(refused.status).toBe(404)
      expect(refused.body.error.code).toBe('not_found')
    }
    expect(await rows(other.user)).toHaveLength(1)
    await expectWhole(user)
    await expectWhole(other.user)
  })

  it('allows five uploads an hour', async () => {
    const user = await h.user()
    let last = await upload(user, await picture(), { expectedRevision: 0 })
    for (let revision = 1; revision < 5; revision++) {
      last = await upload(user, await picture(16, 16, 'jpeg', revision), { expectedRevision: revision, replaces: last.body.photos[0].id })
      expect(last.status).toBe(201)
    }
    const refused = await upload(user, await picture(16, 16, 'jpeg', 99), { expectedRevision: 5, replaces: last.body.photos[0].id })
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatchObject({ code: 'rate_limited', message: 'Photo change limit reached. Try again later.', details: { retryAfterSeconds: expect.any(Number) } })
    expect(await gallery(user)).toEqual(last.body)
    await expectWhole(user)
  })

  it('allows twenty uploads a day', async () => {
    const user = await h.user()
    await h.db.insert(rateLimits).values({ key: `photos.uploads-day:${user.id}`, windowStart: sql`now()`, count: 20 })
    const refused = await upload(user, await picture(), { expectedRevision: 0 })
    expect(refused.status).toBe(429)
    expect(await byteIds(user)).toEqual([])
    // A refused upload does not count against the hour either.
    expect(await h.db.select().from(rateLimits).where(eq(rateLimits.key, `photos.uploads-hour:${user.id}`))).toEqual([])
  })

  it('does not count a repeated request against the limit', async () => {
    const user = await h.user()
    const image = await picture()
    const requestId = crypto.randomUUID()
    await upload(user, image, { expectedRevision: 0, requestId })
    await h.db.update(rateLimits).set({ count: 5 }).where(eq(rateLimits.key, `photos.uploads-hour:${user.id}`))
    expect((await upload(user, image, { expectedRevision: 0, requestId })).status).toBe(201)
  })

  it('refuses a third image while two are being decoded', async () => {
    const image = await picture()
    const results = await Promise.allSettled([processPhoto(image), processPhoto(image), processPhoto(image)])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled', 'rejected'])
    expect((results[2] as PromiseRejectedResult).reason).toMatchObject({ status: 503, code: 'photos_busy' })
    // The places are given back.
    await expect(processPhoto(image)).resolves.toMatchObject({ contentType: 'image/jpeg' })
  })
})

describe('PATCH /api/photos', () => {
  it('moves a photo to another place and keeps every id, caption and byte', async () => {
    const { user, ids } = await withPhotos(4)
    await h.db.update(photos).set({ caption: 'Third' }).where(eq(photos.id, ids[2]!))
    const before = { rows: await rows(user), bytes: await h.db.execute(sql`select photo_id, xmin::text, ctid::text from photo_bytes order by photo_id`) }
    const moved = await change(user, { action: 'move', expectedRevision: 4, photoId: ids[2], toPosition: 1 })
    expect(moved.status).toBe(200)
    expect(moved.body).toEqual({ revision: 5, photos: [{ id: ids[2], caption: 'Third' }, { id: ids[0], caption: null }, { id: ids[1], caption: null }, { id: ids[3], caption: null }] })
    const after = await rows(user)
    expect(after.map(row => row.position)).toEqual([1, 2, 3, 4])
    for (const row of after) expect(row).toEqual({ ...before.rows.find(old => old.id === row.id)!, position: row.position })
    // No row of bytes was written again.
    expect((await h.db.execute(sql`select photo_id, xmin::text, ctid::text from photo_bytes order by photo_id`)).rows).toEqual(before.bytes.rows)
  })

  it('moves a photo towards the end', async () => {
    const { user, ids } = await withPhotos(3)
    const moved = await change(user, { action: 'move', expectedRevision: 3, photoId: ids[0], toPosition: 3 })
    expect(moved.body.photos.map((photo: { id: string }) => photo.id)).toEqual([ids[1], ids[2], ids[0]])
  })

  it('refuses a move to where the photo is, or past the end', async () => {
    const { user, ids } = await withPhotos(2)
    for (const toPosition of [1, 3]) {
      const refused = await change(user, { action: 'move', expectedRevision: 2, photoId: ids[0], toPosition })
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_position')
    }
    for (const toPosition of [0, 5, 1.5, '2']) {
      const refused = await change(user, { action: 'move', expectedRevision: 2, photoId: ids[0], toPosition })
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    expect((await gallery(user)).revision).toBe(2)
  })

  it('removes a photo with its bytes and closes the gap', async () => {
    const { user, ids } = await withPhotos(4)
    const removed = await change(user, { action: 'remove', expectedRevision: 4, photoId: ids[1] })
    expect(removed.status).toBe(200)
    expect(removed.body).toEqual({ revision: 5, photos: [ids[0], ids[2], ids[3]].map(id => ({ id, caption: null })) })
    expect((await rows(user)).map(row => row.position)).toEqual([1, 2, 3])
    expect(await byteIds(user)).toEqual([ids[0]!, ids[2]!, ids[3]!].sort())
    await expectWhole(user)
  })

  it('makes the next photo the primary one when the first is removed, and empties the gallery with the last', async () => {
    const { user, ids } = await withPhotos(2)
    expect((await change(user, { action: 'remove', expectedRevision: 2, photoId: ids[0] })).body).toEqual({ revision: 3, photos: [{ id: ids[1], caption: null }] })
    expect((await rows(user))[0]).toMatchObject({ id: ids[1], position: 1 })
    expect((await change(user, { action: 'remove', expectedRevision: 3, photoId: ids[1] })).body).toEqual({ revision: 4, photos: [] })
    expect(await byteIds(user)).toEqual([])
  })

  it('refuses a change to a photo that is not in the user’s gallery', async () => {
    const { user } = await withPhotos(2)
    const other = await withPhotos(2)
    for (const photoId of [other.ids[0]!, crypto.randomUUID()]) {
      for (const command of [{ action: 'remove' }, { action: 'move', toPosition: 2 }]) {
        const refused = await change(user, { ...command, expectedRevision: 2, photoId })
        expect(refused.status).toBe(404)
        expect(refused.body.error.code).toBe('not_found')
      }
    }
    expect(await gallery(other.user)).toMatchObject({ revision: 2, photos: [{ id: other.ids[0] }, { id: other.ids[1] }] })
    await expectWhole(other.user)
  })

  it('refuses a change made against an older revision', async () => {
    const { user, ids } = await withPhotos(2)
    for (const command of [{ action: 'remove' }, { action: 'move', toPosition: 2 }]) {
      const refused = await change(user, { ...command, expectedRevision: 1, photoId: ids[0] })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 2 } })
    }
    expect((await gallery(user)).photos.map((photo: { id: string }) => photo.id)).toEqual(ids)
  })

  it('applies a repeated request once', async () => {
    const { user, ids } = await withPhotos(3)
    const requestId = crypto.randomUUID()
    const command = { action: 'move', expectedRevision: 3, photoId: ids[0], toPosition: 2, requestId }
    const first = await change(user, command)
    const again = await change(user, command)
    expect(again.status).toBe(200)
    expect(again.body).toEqual(first.body)
    expect(again.body).toMatchObject({ revision: 4, photos: [{ id: ids[1] }, { id: ids[0] }, { id: ids[2] }] })
  })

  it('refuses a request id that was used for another change', async () => {
    const { user, ids } = await withPhotos(3)
    const requestId = crypto.randomUUID()
    await change(user, { action: 'move', expectedRevision: 3, photoId: ids[0], toPosition: 2, requestId })
    const refused = await change(user, { action: 'remove', expectedRevision: 4, photoId: ids[0], requestId })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('request_conflict')
    expect((await gallery(user)).photos).toHaveLength(3)
  })

  it('lets one of two changes made against the same revision through', async () => {
    const { user, ids } = await withPhotos(3)
    const answers = await Promise.all([
      change(user, { action: 'remove', expectedRevision: 3, photoId: ids[0] }),
      change(user, { action: 'move', expectedRevision: 3, photoId: ids[2], toPosition: 1 }),
    ])
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    expect((await gallery(user)).revision).toBe(4)
    expect((await rows(user)).map(row => row.position)).toEqual((await rows(user)).map((_, index) => index + 1))
    await expectWhole(user)
  })

  it('allows forty moves an hour, and removing beyond that', async () => {
    const { user, ids } = await withPhotos(2)
    await h.db.insert(rateLimits).values({ key: `photos.moves-hour:${user.id}`, windowStart: sql`now()`, count: 39 })
    expect((await change(user, { action: 'move', expectedRevision: 2, photoId: ids[0], toPosition: 2 })).status).toBe(200)
    const refused = await change(user, { action: 'move', expectedRevision: 3, photoId: ids[0], toPosition: 1 })
    expect(refused.status).toBe(429)
    expect(refused.body.error.message).toBe('Photo change limit reached. Try again later.')
    expect((await change(user, { action: 'remove', expectedRevision: 3, photoId: ids[0] })).status).toBe(200)
  })

  it('refuses a body that is not one of the two changes', async () => {
    const { user, ids } = await withPhotos(2)
    const base = { expectedRevision: 2, photoId: ids[0] }
    for (const body of [{ ...base, action: 'append' }, { ...base, action: 'remove', toPosition: 2 }, { ...base, action: 'move' }, { action: 'remove', photoId: ids[0] }, { ...base, action: 'remove', requestId: 'again' }]) {
      const refused = await change(user, body)
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
  })
})

describe('PUT /api/photos/:photoId/caption', () => {
  const caption = (user: TestUser, photoId: string, body: Record<string, unknown>) =>
    h.request('PUT', `/api/photos/${photoId}/caption`, { token: user.token, body })

  it('sets, changes and removes a caption without moving the revision', async () => {
    const { user, ids } = await withPhotos(2)
    const set = await caption(user, ids[1]!, { expectedRevision: 2, caption: '  At the lake  ' })
    expect(set.status).toBe(200)
    expect(set.body).toEqual({ revision: 2, photos: [{ id: ids[0], caption: null }, { id: ids[1], caption: 'At the lake' }] })
    expect((await caption(user, ids[1]!, { expectedRevision: 2, caption: 'x'.repeat(40) })).body.photos[1].caption).toBe('x'.repeat(40))
    expect((await caption(user, ids[1]!, { expectedRevision: 2, caption: null })).body.photos[1].caption).toBeNull()
    expect((await rows(user))[1]!.caption).toBeNull()
  })

  it('keeps a caption with its photo through a move', async () => {
    const { user, ids } = await withPhotos(3)
    await caption(user, ids[2]!, { expectedRevision: 3, caption: 'Mine' })
    const moved = await change(user, { action: 'move', expectedRevision: 3, photoId: ids[2], toPosition: 1 })
    expect(moved.body.photos[0]).toEqual({ id: ids[2], caption: 'Mine' })
  })

  it('refuses a caption that is too long, empty, holds control characters or half a surrogate pair', async () => {
    const { user, ids } = await withPhotos(1)
    expect((await caption(user, ids[0]!, { expectedRevision: 1, caption: '🌱'.repeat(40) })).status).toBe(200)
    for (const text of ['x'.repeat(41), '🌱'.repeat(41), '', '   ', 'line\nbreak', 'nul\u0000', 'half \ud83d', 7]) {
      const refused = await caption(user, ids[0]!, { expectedRevision: 2, caption: text })
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    expect((await caption(user, ids[0]!, { expectedRevision: 2 })).status).toBe(400)
    expect((await caption(user, ids[0]!, { expectedRevision: 2, caption: 'Fine', position: 1 })).status).toBe(400)
    expect((await caption(user, 'first', { expectedRevision: 2, caption: 'Fine' })).status).toBe(400)
    expect((await rows(user))[0]!.caption).toBe('🌱'.repeat(40))
  })

  it('refuses a caption written against an older revision', async () => {
    const { user, ids } = await withPhotos(2)
    const refused = await caption(user, ids[0]!, { expectedRevision: 1, caption: 'Late' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 2 } })
  })

  it('refuses a caption on someone else’s photo', async () => {
    const { user } = await withPhotos(1)
    const other = await withPhotos(1)
    const refused = await caption(user, other.ids[0]!, { expectedRevision: 1, caption: 'Not mine' })
    expect(refused.status).toBe(404)
    expect((await rows(other.user))[0]!.caption).toBeNull()
  })
})

describe('GET /api/photos/:photoId', () => {
  it('serves the stored bytes to their owner, never to be stored or sniffed', async () => {
    const user = await h.user()
    const added = await upload(user, await picture(), { expectedRevision: 0 })
    const served = await load(user, added.body.photos[0].id)
    expect(served.status).toBe(200)
    expect(served.headers.get('Content-Type')).toBe('image/jpeg')
    expect(served.headers.get('Cache-Control')).toBe('private, no-store')
    expect(served.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const [stored] = await h.db.select().from(photoBytes).where(eq(photoBytes.userId, user.id))
    expect(Buffer.from(await served.arrayBuffer()).equals(stored!.bytes)).toBe(true)
  })

  it('serves a photo to the people who may see it and to nobody else', async () => {
    const [owner, contact, stranger, admirer] = [await f.friend(), await f.onboarded(), await f.onboarded(), await f.friend()]
    const far = await f.friend({ at: { latitude: 34.05, longitude: -118.24 } })
    const { id } = (await rows(owner))[0]!
    await f.connect(owner, contact)
    expect((await load(contact, id)).status).toBe(200)
    // Friends may show the two to each other, so the photo loads before they have met.
    expect((await load(admirer, id)).status).toBe(200)
    for (const viewer of [stranger, far]) {
      const refused = await load(viewer, id)
      expect(refused.status).toBe(404)
      expect(ErrorResponseSchema.parse(await refused.json()).error).toEqual({ code: 'not_found', message: 'Photo unavailable.' })
    }
  })

  it('serves a photo to the other side of a waiting request while both are discoverable', async () => {
    const [owner, asker] = [await f.friend(), await f.friend({ at: { latitude: 34.05, longitude: -118.24 } })]
    const { id } = (await rows(owner))[0]!
    expect((await load(asker, id)).status).toBe(404)
    await f.request(asker, owner)
    expect((await load(asker, id)).status).toBe(200)
    await f.saveSettings(owner, { discoverable: false })
    expect((await load(asker, id)).status).toBe(404)
  })

  it('stops serving a photo once either of the two has blocked the other', async () => {
    const [owner, contact] = [await f.onboarded(), await f.onboarded()]
    const { id } = (await rows(owner))[0]!
    await f.connect(owner, contact)
    expect((await load(contact, id)).status).toBe(200)
    await f.block(owner, contact)
    expect((await load(contact, id)).status).toBe(404)
    expect((await load(owner, id)).status).toBe(200)
  })

  it('refuses a request without a session, a malformed id and an id that names nothing', async () => {
    const { user, ids } = await withPhotos(1)
    expect((await load(null, ids[0]!)).status).toBe(401)
    expect((await load(user, 'first')).status).toBe(400)
    expect((await load(user, crypto.randomUUID())).status).toBe(404)
  })
})

describe('photo rows and their bytes', () => {
  it('cannot hold a photo without bytes, or with the bytes of another user', async () => {
    const [user, other] = [await h.user(), await h.user()]
    const row = { userId: user.id, position: 1, contentType: 'image/jpeg', byteSize: 4, width: 1, height: 1 }
    await expect(h.db.insert(photos).values({ ...row, id: crypto.randomUUID() })).rejects.toMatchObject({ cause: { constraint: 'photos_bytes_fk' } })
    const [theirs] = await h.db.insert(photoBytes).values({ userId: other.id, bytes: Buffer.from([1]) }).returning({ id: photoBytes.photoId })
    await expect(h.db.insert(photos).values({ ...row, id: theirs!.id })).rejects.toMatchObject({ cause: { constraint: 'photos_bytes_fk' } })
  })

  // The same app on a database handle that writes down every statement it sends.
  const statements: string[] = []
  const pool = new pg.Pool({ connectionString: h.env.DATABASE_URL, max: 4 })
  const watched = createApp({ ...h.deps, db: drizzle({ client: pool, schema, logger: { logQuery: statement => { statements.push(statement) } } }) })
  afterAll(() => pool.end())

  it('are read by one query only, the one that serves a photo', async () => {
    const [user, contact] = [await h.user(), await f.onboarded()]
    const call = async (method: string, path: string, body?: unknown, type = 'application/json') => {
      const response = await watched.request(path, {
        method, headers: { Authorization: `Bearer ${user.token}`, ...(body === undefined ? {} : { 'Content-Type': type }) },
        body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
      })
      expect([method, path, response.status < 300]).toEqual([method, path, true])
      return response.headers.get('Content-Type')?.startsWith('application/json') ? GallerySchema.safeParse(await response.json()).data : undefined
    }
    const id = () => crypto.randomUUID()
    const add = async (path: string, image: Uint8Array) => (await call('POST', path, image, 'image/jpeg'))!.photos.map(photo => photo.id)
    // Every route of the account, the profile and the photos, each one succeeding.
    await call('POST', '/api/account/onboarding', { username: 'watched', displayName: 'Watched', birthdate: '2000-01-01' })
    await call('GET', '/api/account')
    await call('PUT', '/api/profile', { username: 'watched', displayName: 'Watched', bio: null, city: null, interests: ['Coffee'] })
    await call('GET', '/api/profile/details')
    await call('PUT', '/api/profile/details', { expectedRevision: 0, facts: { education: '', occupation: '', languages: [], visibility: { education: false, occupation: false, languages: false } } })
    await call('GET', '/api/profile/customization')
    await call('PUT', '/api/profile/customization', { expectedRevision: 0, customization: { interestOrder: [], audiences: { education: 'both', occupation: 'both', languages: 'both' }, gardenItem: null, prompts: [], datingBio: null } })
    const [first] = await add(`/api/photos?expectedRevision=0&requestId=${id()}`, await picture())
    const [, second] = await add(`/api/photos?expectedRevision=1&requestId=${id()}`, await picture(20, 20))
    const [replaced] = await add(`/api/photos?expectedRevision=2&requestId=${id()}&replaces=${first}`, await picture(24, 24))
    await call('GET', '/api/photos')
    await call('PUT', `/api/photos/${replaced}/caption`, { expectedRevision: 3, caption: 'First' })
    await call('PATCH', '/api/photos', { action: 'move', expectedRevision: 3, requestId: id(), photoId: replaced, toPosition: 2 })
    await call('PATCH', '/api/photos', { action: 'remove', expectedRevision: 4, requestId: id(), photoId: second })
    await f.connect(user, contact)
    await call('GET', `/api/profiles/${contact.id}?mode=friends`)
    await call('GET', `/api/profiles/${user.id}?mode=dating`)
    await call('GET', `/api/photos/${replaced}`)
    await call('DELETE', '/api/account', { confirm: 'DELETE' })

    const naming = [...new Set(statements.filter(statement => statement.includes('"bytes"')))]
    const writes = naming.filter(statement => statement.startsWith('insert into "photo_bytes"'))
    const reads = naming.filter(statement => !writes.includes(statement))
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatch(/returning "photo_id"$/)
    expect(reads).toHaveLength(1)
    expect(reads[0]).toMatch(/^select "photos"\."content_type", "photo_bytes"\."bytes" from "photos" inner join "photo_bytes"/)
    // Nothing asks for whole rows of the table either.
    expect(statements.filter(statement => /select \* from "photo_bytes"|from "photo_bytes" [^"]*\*/.test(statement))).toEqual([])
  })

  it('go together when the account is deleted', async () => {
    const { user } = await withPhotos(3)
    const other = await withPhotos(1)
    await h.db.delete(users).where(eq(users.id, user.id))
    expect(await rows(user)).toEqual([])
    expect(await byteIds(user)).toEqual([])
    expect(await h.db.select().from(photoGalleries).where(eq(photoGalleries.userId, user.id))).toEqual([])
    await expectWhole(other.user)
    expect(await rows(other.user)).toHaveLength(1)
  })
})
