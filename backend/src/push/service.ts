import { and, desc, eq, notInArray, sql } from 'drizzle-orm'
import type { RegisterPushDevice } from '../../../shared/push.js'
import type { Db, Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { pushDevices } from './schema.js'

/** How many devices one account keeps. Registering another forgets the one seen longest ago. */
export const MAX_DEVICES = 10

/**
 * Registers a device for the user's notifications, or notes that a registered one is still in
 * use. A token belongs to one account at a time: registering it from another account moves it
 * there.
 */
export function registerDevice(db: Db, userId: string, device: RegisterPushDevice) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    await tx.insert(pushDevices).values({ ...device, userId })
      .onConflictDoUpdate({ target: pushDevices.token, set: { userId, platform: device.platform, lastSeenAt: sql`now()` } })
    const kept = tx.select({ token: pushDevices.token }).from(pushDevices).where(eq(pushDevices.userId, userId))
      .orderBy(desc(pushDevices.lastSeenAt), desc(pushDevices.token)).limit(MAX_DEVICES)
    await tx.delete(pushDevices).where(and(eq(pushDevices.userId, userId), notInArray(pushDevices.token, kept)))
  })
}

/** Forgets a device. Only the account it is registered to can; for anyone else nothing changes. */
export async function removeDevice(db: Queryable, userId: string, token: string) {
  await db.delete(pushDevices).where(and(eq(pushDevices.token, token), eq(pushDevices.userId, userId)))
}
