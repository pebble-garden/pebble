import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { photoBytes, photoGalleries, photos } from '../../src/photos/schema.js'
import { stableId } from './ids.js'
import type { OldCaption, OldGallery } from './source.js'

// The old API stored an image only after its own processing, as a baseline JPEG of at most 512
// by 512 pixels and 262,144 bytes. The new one serves stored bytes as they are, so only an image
// of that profile is copied.
const MAX_SIDE = 512
const MAX_BYTES = 262_144

export interface MappedGallery {
  gallery: typeof photoGalleries.$inferInsert
  bytes: Array<typeof photoBytes.$inferInsert>
  photos: Array<typeof photos.$inferInsert>
  // The SHA-256 of each photo's bytes, by photo id, for the check after writing.
  hashes: Map<string, string>
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest()

/** Captions by user and the SHA-256 of the image they belong to. */
export function captionIndex(captions: readonly OldCaption[]) {
  return new Map(captions.map(caption => [`${caption.user_id}\n${caption.image_sha.toString('hex')}`, caption.caption]))
}

/** Why the image is outside the old processed profile, or null when it is inside. */
async function imageProblem(image: Buffer) {
  if (image.length > MAX_BYTES) return `${image.length} bytes, over ${MAX_BYTES}`
  const metadata = await sharp(image).metadata().catch(() => null)
  if (!metadata) return 'not a readable image'
  if (metadata.format !== 'jpeg') return `a ${metadata.format} image, not a JPEG`
  if (metadata.isProgressive) return 'a progressive JPEG'
  if (!metadata.width || !metadata.height || metadata.width > MAX_SIDE || metadata.height > MAX_SIDE) return `${metadata.width}×${metadata.height} pixels, over ${MAX_SIDE}`
  return null
}

/**
 * The gallery, photo and bytes rows for one old `photo_private.photos` row, or the reason the
 * gallery is reported for a decision: one image outside the old profile holds back the whole
 * gallery, so that its positions are not changed without someone deciding.
 */
export async function mapGallery(old: OldGallery, captions: Map<string, string>): Promise<MappedGallery | { problem: string }> {
  const images = old.jpeg ? [old.jpeg, ...old.extra_jpegs] : []
  const mapped: MappedGallery = {
    gallery: { userId: old.user_id, revision: old.revision, updatedAt: old.updated_at },
    bytes: [],
    photos: [],
    hashes: new Map(),
  }
  for (const [index, image] of images.entries()) {
    const position = index + 1
    const problem = await imageProblem(image)
    if (problem) return { problem: `photo ${position} is ${problem}` }
    const { width, height } = await sharp(image).metadata()
    const id = stableId('photo', old.user_id, String(position))
    const hash = sha256(image)
    mapped.bytes.push({ photoId: id, userId: old.user_id, bytes: image })
    mapped.photos.push({
      id,
      userId: old.user_id,
      position,
      contentType: 'image/jpeg',
      byteSize: image.length,
      width: width!,
      height: height!,
      caption: captions.get(`${old.user_id}\n${hash.toString('hex')}`) ?? null,
      createdAt: old.updated_at,
    })
    mapped.hashes.set(id, hash.toString('hex'))
  }
  return mapped
}
