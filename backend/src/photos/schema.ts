import { sql } from 'drizzle-orm'
import { check, integer, pgTable, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { createdAt, revision, updatedAt, userRef } from '../db/columns.js'

// One row per user who has ever changed their photos. Every change to the gallery (add, remove,
// reorder) adds one to `revision`; a caption edit does not.
export const photoGalleries = pgTable('photo_galleries', {
  userId: userRef().primaryKey(),
  revision: revision(),
  updatedAt: updatedAt(),
}, table => [
  check('photo_galleries_revision_check', sql`${table.revision} >= 0`),
])

// One stored photo. The bytes are in object storage under `object_key`, never here. A photo is
// never rewritten: replacing one deletes the row and adds another, so an id always names the
// same bytes and clients may cache by it. Position 1 is the primary photo.
export const photos = pgTable('photos', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: userRef(),
  position: smallint('position').notNull(),
  objectKey: text('object_key').notNull().unique(),
  contentType: text('content_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  caption: text('caption'),
  createdAt: createdAt(),
}, table => [
  // Checked row by row, so reordering deletes the user's rows and inserts them again.
  uniqueIndex('photos_user_position_index').on(table.userId, table.position),
  check('photos_position_check', sql`${table.position} between 1 and 4`),
  check('photos_size_check', sql`${table.byteSize} > 0 and ${table.width} > 0 and ${table.height} > 0`),
  check('photos_caption_check', sql`char_length(${table.caption}) between 1 and 40 and ${table.caption} !~ '^\\s|\\s$|[[:cntrl:]]'`),
])
