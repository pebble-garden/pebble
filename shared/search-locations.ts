import { z } from 'zod'
import { FriendsLabelSchema } from './friends-search-preferences.js'
const id = z.uuid().transform(value => value.toLowerCase())
export const SearchModeSchema = z.enum(['friends', 'dating'])
export const SearchLocationReceiptSchema = z.object({ id, mode: SearchModeSchema, source: z.enum(['home', 'temporary']), areaLabel: FriendsLabelSchema,
  method: z.enum(['geocoded-area', 'device-reported', 'selected-area']), expiresAt: z.iso.datetime({ offset: true }), usable: z.boolean() }).strict()
export type SearchLocationReceipt = z.infer<typeof SearchLocationReceiptSchema>
