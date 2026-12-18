import { sql } from 'drizzle-orm'
import { check, customType, foreignKey, integer, pgTable, smallint, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, revision, updatedAt, userRef } from '../db/columns.js'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// One row per user who has ever changed their photos. Every change to the gallery (add, remove,
// reorder) adds one to `revision`; a caption edit does not.
export const photoGalleries = pgTable('photo_galleries', {
  userId: userRef().primaryKey(),
  revision: revision(),
  updatedAt: updatedAt(),
}, table => [
  check('photo_galleries_revision_check', sql`${table.revision} >= 0`),
])

// The bytes of every stored photo, one row per photo, kept apart from `photos` so that listing
// and reordering photos never reads or rewrites an image. A row is written once, together with
// its photo, and deleted with it; nothing updates one. Only the query that serves a photo
// selects `bytes`.
export const photoBytes = pgTable('photo_bytes', {
  photoId: uuid('photo_id').primaryKey().defaultRandom(),
  userId: userRef(),
  // The processed image exactly as it is served.
  bytes: bytea('bytes').notNull(),
}, table => [
  // The target of the foreign key from `photos`, which names the photo and its owner together.
  unique('photo_bytes_photo_owner_unique').on(table.photoId, table.userId),
])

// One stored photo. Its bytes are the `photo_bytes` row of the same id and owner, which must
// exist first and takes the photo with it when it is deleted. A photo is never rewritten:
// replacing one deletes it and adds another, so an id always names the same bytes and clients
// may cache by it. Position 1 is the primary photo.
export const photos = pgTable('photos', {
  id: uuid('id').primaryKey(),
  userId: userRef(),
  position: smallint('position').notNull(),
  contentType: text('content_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  caption: text('caption'),
  createdAt: createdAt(),
}, table => [
  foreignKey({ name: 'photos_bytes_fk', columns: [table.id, table.userId], foreignColumns: [photoBytes.photoId, photoBytes.userId] }).onDelete('cascade'),
  // Checked row by row, so reordering deletes the user's rows and inserts them again.
  uniqueIndex('photos_user_position_index').on(table.userId, table.position),
  check('photos_position_check', sql`${table.position} between 1 and 4`),
  check('photos_size_check', sql`${table.byteSize} > 0 and ${table.width} > 0 and ${table.height} > 0`),
  check('photos_caption_check', sql`char_length(${table.caption}) between 1 and 40 and ${table.caption} !~ '^\\s|\\s$|[[:cntrl:]]'`),
])
