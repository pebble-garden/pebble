import { z } from 'zod'
import { RevisionSchema } from './api.js'

/**
 * Every switch a user has. `notifications` and `discoverable` are master switches: with
 * `notifications` off no category notifies, and with `discoverable` off the user is in neither
 * Friends nor Dating discovery, whatever the switches below them say.
 */
export const SettingsValuesSchema = z.object({
  notifications: z.boolean(),
  // A stored choice no screen shows: the schedule's own switch decides whether it is shared.
  availability: z.boolean(),
  discoverable: z.boolean(),
  // Whether the app may use the device's position to suggest a search area.
  location: z.boolean(),
  // Notification categories.
  messages: z.boolean(),
  matches: z.boolean(),
  // Per-mode discovery switches.
  friendsDiscovery: z.boolean(),
  datingDiscovery: z.boolean(),
}).strict()

/** `GET /api/settings`, and what a save answers. `revision` is 0 until the first save. */
export const SettingsSchema = z.object({ revision: RevisionSchema, settings: SettingsValuesSchema })

/** `PUT /api/settings`: every switch, saved together. */
export const SaveSettingsSchema = z.object({ expectedRevision: RevisionSchema, settings: SettingsValuesSchema }).strict()

export type SettingsValues = z.infer<typeof SettingsValuesSchema>
export type Settings = z.infer<typeof SettingsSchema>
export type SaveSettings = z.infer<typeof SaveSettingsSchema>

export function sameSettings(a: SettingsValues, b: SettingsValues) {
  return SettingsValuesSchema.keyof().options.every(key => a[key] === b[key])
}
