import { z } from 'zod'
import { RequestIdSchema, RevisionSchema, UuidSchema } from './api.js'
import { storedText } from './text.js'

/** How many photos a gallery holds. */
export const photoLimit = 4
/** The largest image an upload may be, in bytes. */
export const photoUploadBytes = 5 * 1024 * 1024
/** The kinds of image an upload may be. Whatever is sent, the stored photo is a JPEG. */
export const photoUploadTypes = ['image/jpeg', 'image/png', 'image/webp'] as const
/** Short enough to sit on a photo without covering it. */
export const photoCaptionLimit = 40

const caption = z.string().trim().pipe(storedText(photoCaptionLimit).min(1))
  .refine(value => !/\p{Cc}/u.test(value), 'Remove control characters.')

/** One photo of a gallery. `GET /api/photos/:id` serves the image. */
export const PhotoSchema = z.object({ id: UuidSchema, caption: z.string().nullable() })

/**
 * A user's photos in order; the first is the primary photo. `revision` counts the changes to
 * which photos there are and where they stand. A caption edit does not move it.
 */
export const GallerySchema = z.object({ revision: RevisionSchema, photos: z.array(PhotoSchema).max(photoLimit) })

/** The query of `POST /api/photos`. The body is the image itself. */
export const AddPhotoQuerySchema = z.object({
  expectedRevision: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).transform(Number).pipe(RevisionSchema),
  requestId: RequestIdSchema,
  // The photo the new one takes the place of. Without it the new photo goes last.
  replaces: UuidSchema.optional(),
}).strict()

const change = { expectedRevision: RevisionSchema, requestId: RequestIdSchema, photoId: UuidSchema }

/** `PATCH /api/photos`: move a photo to another place, or remove one. */
export const ChangeGallerySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('move'), ...change, toPosition: z.number().int().min(1).max(photoLimit) }).strict(),
  z.object({ action: z.literal('remove'), ...change }).strict(),
])

/** `PUT /api/photos/:photoId/caption`. Null removes the caption. */
export const SaveCaptionSchema = z.object({ expectedRevision: RevisionSchema, caption: caption.nullable() }).strict()

export type Photo = z.infer<typeof PhotoSchema>
export type Gallery = z.infer<typeof GallerySchema>
export type AddPhotoQuery = z.infer<typeof AddPhotoQuerySchema>
export type ChangeGallery = z.infer<typeof ChangeGallerySchema>
export type SaveCaption = z.infer<typeof SaveCaptionSchema>
