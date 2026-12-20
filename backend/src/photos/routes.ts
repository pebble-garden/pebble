import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { AddPhotoQuerySchema, ChangeGallerySchema, photoUploadBytes, photoUploadTypes, SaveCaptionSchema } from '../../../shared/photos.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { largerBody } from '../http/body-limit.js'
import { badRequest, notFound } from '../http/errors.js'
import { rateLimit } from '../http/rate-limit.js'
import { body, param, query } from '../http/validate.js'
import { addPhoto, changeGallery, getGallery, readPhoto, saveCaption } from './service.js'

const isUploadType = (type: string | undefined): type is typeof photoUploadTypes[number] =>
  (photoUploadTypes as readonly (string | undefined)[]).includes(type)

/** Mounted at `/api/photos`. */
export function photosRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.get('/', async c => c.json(await getGallery(c.var.deps.db, c.var.user.id)))

  // The body is the image. This limit bounds the decoding one user can ask for; how many photos
  // they may add is counted in the service.
  app.post('/', rateLimit({ name: 'photos.upload', max: 30, windowSeconds: 600 }), largerBody(photoUploadBytes), async c => {
    const request = query(c, AddPhotoQuerySchema)
    if (!isUploadType(c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase())) {
      throw badRequest('unsupported_photo', 'Choose a JPEG, PNG or WebP photo up to 5 MB.')
    }
    const upload = Buffer.from(await c.req.arrayBuffer())
    return c.json(await addPhoto(c.var.deps, c.var.user.id, request, upload), 201)
  })

  app.patch('/', rateLimit({ name: 'photos.change', max: 60, windowSeconds: 60 }), async c =>
    c.json(await changeGallery(c.var.deps, c.var.user.id, await body(c, ChangeGallerySchema))))

  app.put('/:photoId/caption', rateLimit({ name: 'photos.caption', max: 60, windowSeconds: 60 }), async c =>
    c.json(await saveCaption(c.var.deps, c.var.user.id, param(c, 'photoId', UuidSchema), await body(c, SaveCaptionSchema))))

  // Who may load a photo can change from one request to the next, so the answer is never stored
  // (`app.ts` marks every API response `no-store`). An id always names the same bytes, so a
  // client may keep what it has loaded for as long as it shows it.
  app.get('/:photoId', async c => {
    const photo = await readPhoto(c.var.deps.db, c.var.user.id, param(c, 'photoId', UuidSchema))
    if (!photo) throw notFound('not_found', 'Photo unavailable.')
    return c.body(new Uint8Array(photo.bytes), 200, { 'Content-Type': photo.contentType, 'X-Content-Type-Options': 'nosniff' })
  })

  return app
}
