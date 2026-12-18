import { createHash } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import { photoLimit, type AddPhotoQuery, type ChangeGallery, type Gallery, type SaveCaption } from '../../../shared/photos.js'
import type { Deps } from '../context.js'
import type { Queryable, Tx } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { badRequest, conflict, notFound, tooManyRequests } from '../http/errors.js'
import { claimRequest } from '../http/idempotency.js'
import { take, type Limit } from '../http/rate-limit.js'
import { checkRevision } from '../http/revision.js'
import { peopleListing } from '../profile/service.js'
import { profileAudience } from '../rules/audience.js'
import { processPhoto } from './image.js'
import { photoBytes, photoGalleries, photos } from './schema.js'

type PhotoRow = typeof photos.$inferSelect

// A replaced photo counts as an upload like any other. Removing a photo is never limited.
const UPLOADS_PER_HOUR: Limit = { name: 'photos.uploads-hour', max: 5, windowSeconds: 60 * 60 }
const UPLOADS_PER_DAY: Limit = { name: 'photos.uploads-day', max: 20, windowSeconds: 24 * 60 * 60 }
const MOVES_PER_HOUR: Limit = { name: 'photos.moves-hour', max: 40, windowSeconds: 60 * 60 }

const noPhoto = () => notFound('not_found', 'Photo unavailable.')

/** A user's photos in order with their gallery's revision: none at revision 0 until the first change. */
export async function getGallery(db: Queryable, userId: string): Promise<Gallery> {
  const [gallery] = await db.select({ revision: photoGalleries.revision }).from(photoGalleries).where(eq(photoGalleries.userId, userId))
  const rows = await db.select({ id: photos.id, caption: photos.caption }).from(photos).where(eq(photos.userId, userId)).orderBy(asc(photos.position))
  return { revision: gallery?.revision ?? 0, photos: rows }
}

/** Counts one change against each limit and refuses it with 429 when one of them is used up. */
async function spend(tx: Tx, userId: string, ...limits: Limit[]) {
  for (const limit of limits) {
    const retryAfterSeconds = await take(tx, limit, userId)
    if (retryAfterSeconds !== null) throw tooManyRequests(retryAfterSeconds, 'Photo change limit reached. Try again later.')
  }
}

/**
 * Puts the user's photos in the given order, the first at position 1. Positions are unique row
 * by row, so the rows are deleted and written again; ids, captions and bytes stay as they are.
 */
async function arrange(tx: Tx, userId: string, ordered: PhotoRow[]) {
  await tx.delete(photos).where(eq(photos.userId, userId))
  if (ordered.length > 0) await tx.insert(photos).values(ordered.map((row, index) => ({ ...row, position: index + 1 })))
}

/** Deletes a photo's bytes, which takes its row along. */
const erase = (tx: Tx, userId: string, photoId: string) =>
  tx.delete(photoBytes).where(and(eq(photoBytes.photoId, photoId), eq(photoBytes.userId, userId)))

/**
 * Runs one change to which photos a user has or where they stand: serialized per user, applied
 * once per request id, and only against the revision the client saw. `apply` gets the photos in
 * order and makes the change; the revision then moves on by one. A request that was applied
 * before changes nothing and is answered with the gallery as it is now.
 */
function change(
  { db, realtime }: Pick<Deps, 'db' | 'realtime'>,
  userId: string,
  request: { requestId: string, expectedRevision: number, command: unknown },
  apply: (tx: Tx, rows: PhotoRow[]) => Promise<void>,
): Promise<Gallery> {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    if (await claimRequest(tx, { userId, scope: 'photos', requestId: request.requestId, command: request.command }) === 'new') {
      const [gallery] = await tx.select({ revision: photoGalleries.revision }).from(photoGalleries).where(eq(photoGalleries.userId, userId))
      checkRevision(gallery?.revision ?? 0, request.expectedRevision)
      await apply(tx, await tx.select().from(photos).where(eq(photos.userId, userId)).orderBy(asc(photos.position)))
      await tx.insert(photoGalleries).values({ userId, revision: 1 }).onConflictDoUpdate({
        target: photoGalleries.userId,
        set: { revision: sql`${photoGalleries.revision} + 1`, updatedAt: sql`now()` },
      })
      await realtime.publish(tx, [userId, ...await peopleListing(tx, userId)], { event: 'changed' })
    }
    return getGallery(tx, userId)
  })
}

/**
 * Stores an uploaded image as a photo: last in the gallery, or in the place of the photo
 * `replaces` names, which is deleted with its bytes and its caption. The image is processed
 * before the transaction opens, so no lock is held while it is decoded.
 */
export async function addPhoto(deps: Pick<Deps, 'db' | 'realtime'>, userId: string, request: AddPhotoQuery, upload: Buffer): Promise<Gallery> {
  const photo = await processPhoto(upload)
  const { requestId, expectedRevision } = request
  const command = { action: 'add', expectedRevision, replaces: request.replaces ?? null, image: createHash('sha256').update(upload).digest('hex') }
  return change(deps, userId, { requestId, expectedRevision, command }, async (tx, rows) => {
    const replaced = rows.find(row => row.id === request.replaces)
    if (request.replaces !== undefined && !replaced) throw noPhoto()
    if (!replaced && rows.length >= photoLimit) throw conflict('gallery_full', 'Your gallery is full. Remove a photo before adding another.')
    await spend(tx, userId, UPLOADS_PER_HOUR, UPLOADS_PER_DAY)
    if (replaced) await erase(tx, userId, replaced.id)
    const [stored] = await tx.insert(photoBytes).values({ userId, bytes: photo.bytes }).returning({ id: photoBytes.photoId })
    await tx.insert(photos).values({
      id: stored!.id, userId, position: replaced?.position ?? rows.length + 1,
      contentType: photo.contentType, byteSize: photo.bytes.length, width: photo.width, height: photo.height,
    })
  })
}

/** Moves one of the user's photos to another place, or removes one and closes the gap it leaves. */
export function changeGallery(deps: Pick<Deps, 'db' | 'realtime'>, userId: string, input: ChangeGallery): Promise<Gallery> {
  const { requestId, ...command } = input
  return change(deps, userId, { requestId, expectedRevision: input.expectedRevision, command }, async (tx, rows) => {
    const index = rows.findIndex(row => row.id === input.photoId)
    if (index < 0) throw noPhoto()
    if (input.action === 'remove') {
      await erase(tx, userId, input.photoId)
      if (index < rows.length - 1) await arrange(tx, userId, rows.filter(row => row.id !== input.photoId))
      return
    }
    await spend(tx, userId, MOVES_PER_HOUR)
    if (input.toPosition > rows.length || input.toPosition === index + 1) throw badRequest('invalid_position', 'Choose a different place for this photo.')
    const [moved] = rows.splice(index, 1)
    rows.splice(input.toPosition - 1, 0, moved!)
    await arrange(tx, userId, rows)
  })
}

/** Sets or removes the caption of one of the user's photos. The gallery's revision stays where it is. */
export function saveCaption({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, photoId: string, input: SaveCaption): Promise<Gallery> {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    checkRevision((await getGallery(tx, userId)).revision, input.expectedRevision)
    const updated = await tx.update(photos).set({ caption: input.caption })
      .where(and(eq(photos.id, photoId), eq(photos.userId, userId))).returning({ id: photos.id })
    if (updated.length === 0) throw noPhoto()
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getGallery(tx, userId)
  })
}

/**
 * A photo as it is served, for a viewer who may see its owner's profile right now; null for
 * anyone else and when there is no such photo. With the usage dashboard's `getUsageUserPhoto`, the
 * only query that reads a photo's bytes.
 */
export async function readPhoto(db: Queryable, viewerId: string, photoId: string) {
  const [photo] = await db.select({ contentType: photos.contentType, bytes: photoBytes.bytes }).from(photos)
    .innerJoin(photoBytes, eq(photoBytes.photoId, photos.id))
    .where(and(eq(photos.id, photoId), profileAudience(viewerId, photos.userId)))
  return photo ?? null
}
