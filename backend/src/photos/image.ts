import sharp from 'sharp'
import { ApiError, badRequest, unavailable } from '../http/errors.js'

/** A photo as it is stored and served: a baseline JPEG no larger than 512 by 512. */
export interface ProcessedPhoto {
  bytes: Buffer
  contentType: 'image/jpeg'
  width: number
  height: number
}

const MAX_SIDE = 512
const MAX_STORED_BYTES = 262_144
// What a transparent image is laid over.
const BACKGROUND = '#FAFBF7'
// Decoding an image takes memory and a thread. This protects the process it runs in; it is not a
// quota, and every instance has its own.
const MAX_AT_ONCE = 2
let running = 0

const notAPhoto = () => badRequest('unsupported_photo', 'Choose a JPEG, PNG or WebP photo up to 5 MB.')
const notStill = () => badRequest('unsupported_photo', 'Choose a still JPEG, PNG or WebP photo.')
const unreadable = () => badRequest('photo_unreadable', 'This photo could not be processed. Choose a still JPEG, PNG or WebP under 16 megapixels.')

function looksLikePhoto(input: Buffer) {
  const jpeg = input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff
  const png = input.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const webp = input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP'
  return input.length >= 12 && (jpeg || png || webp)
}

/**
 * Turns an uploaded image into the photo that is stored: turned upright, fitted inside 512 by
 * 512 without enlarging, laid over the app's background where it is transparent, in sRGB, as a
 * JPEG without the metadata the camera wrote. Anything that is not a still JPEG, PNG or WebP
 * of at most 16 megapixels is refused with 400; when the process is already busy with two
 * images the answer is 503.
 */
export async function processPhoto(input: Buffer): Promise<ProcessedPhoto> {
  if (!looksLikePhoto(input)) throw notAPhoto()
  if (running >= MAX_AT_ONCE) throw unavailable('photos_busy', 'Photo processing is busy. Try again shortly.')
  running += 1
  try {
    const image = sharp(input, { limitInputPixels: 16e6, failOn: 'error', animated: false }).timeout({ seconds: 5 })
    const { format, pages } = await image.metadata()
    if (format !== 'jpeg' && format !== 'png' && format !== 'webp') throw notAPhoto()
    if ((pages ?? 1) > 1) throw notStill()
    const { data, info } = await image
      .autoOrient()
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: BACKGROUND })
      .toColourspace('srgb')
      .jpeg({ quality: 80, progressive: false })
      .toBuffer({ resolveWithObject: true })
    if (data.length > MAX_STORED_BYTES) throw unreadable()
    return { bytes: data, contentType: 'image/jpeg', width: info.width, height: info.height }
  } catch (error) {
    throw error instanceof ApiError ? error : unreadable()
  } finally {
    running -= 1
  }
}
