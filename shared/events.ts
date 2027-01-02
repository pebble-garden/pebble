import { z } from 'zod'
import { DateSchema, PageQuerySchema, TimestampSchema, UuidSchema, pageSchema } from './api.js'

/** What the event's source says of it. The directory shows `active` and `rescheduled` events only. */
export const EventStatusSchema = z.enum(['active', 'inactive', 'offsale', 'cancelled', 'postponed', 'rescheduled'])

/**
 * A campus event, as anyone may read it without signing in. `distanceMiles` is set only in a
 * list that was asked for from a position, and only for an event whose place is known.
 */
export const EventSchema = z.object({
  id: UuidSchema,
  title: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  startsAt: TimestampSchema.nullable(),
  endsAt: TimestampSchema.nullable(),
  locationName: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  // A picture hosted by the event's source.
  imageUrl: z.string().nullable(),
  source: z.string(),
  // The event's own page at its source.
  sourceUrl: z.string().nullable(),
  status: EventStatusSchema,
  distanceMiles: z.number().nullable(),
})

const category = z.string().trim().min(1).max(80).refine(value => !value.includes('\0'))
const campusDate = DateSchema.refine(day => !day.startsWith('0000-'), 'Invalid calendar year.')

/** The query of `GET /api/events`. `latitude` and `longitude` come together or not at all. */
export const EventsQuerySchema = PageQuerySchema.extend({
  category: z.union([category, z.array(category).min(1).max(20)]).optional(),
  q: z.string().trim().min(1).max(120).refine(value => !value.includes('\0') && value.split(/\s+/).length <= 12).optional(),
  startDate: campusDate.optional(),
  endDate: campusDate.optional(),
  includeTotal: z.enum(['true', 'false']).optional(),
  latitude: z.coerce.number().min(-90).max(90).optional(),
  longitude: z.coerce.number().min(-180).max(180).optional(),
}).refine(value => !value.startDate || !value.endDate || value.startDate <= value.endDate,
  { path: ['endDate'], message: 'The end date must not precede the start date.' })
  .refine(value => (value.latitude === undefined) === (value.longitude === undefined), { path: ['latitude'], message: 'Send latitude and longitude together.' })

/**
 * A page of the directory. `categories` names every category that has an event to show right
 * now, whatever category the page was filtered by.
 */
export const EventsPageSchema = pageSchema(EventSchema).extend({
  categories: z.array(z.string()),
  // Requested explicitly so existing list reads do not pay for a full count.
  total: z.number().int().nonnegative().optional(),
})

export type EventStatus = z.infer<typeof EventStatusSchema>
export type LiveEvent = z.infer<typeof EventSchema>
export type EventsQuery = z.infer<typeof EventsQuerySchema>
export type EventsPage = z.infer<typeof EventsPageSchema>
