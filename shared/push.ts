import { z } from 'zod'

// Push notifications: what one can be about, and how a phone registers for them.

/**
 * What a notification is about. It travels in the notification's data as `kind`, and the app
 * opens the matching screen when the notification is tapped.
 */
export const PushKindSchema = z.enum(['message', 'connection_request', 'connection_accepted'])
export type PushKind = z.infer<typeof PushKindSchema>

/** The address the push service gave one installation of the app. */
const DeviceTokenSchema = z.string().min(20).max(4096)

/** Body of `POST /api/push/devices`. */
export const RegisterPushDeviceSchema = z.object({ token: DeviceTokenSchema, platform: z.enum(['android', 'ios']) }).strict()
export type RegisterPushDevice = z.infer<typeof RegisterPushDeviceSchema>

/** Body of `DELETE /api/push/devices`. */
export const RemovePushDeviceSchema = z.object({ token: DeviceTokenSchema }).strict()
export type RemovePushDevice = z.infer<typeof RemovePushDeviceSchema>
