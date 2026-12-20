import { eq } from 'drizzle-orm'
import type { AccountSummary } from '../../../shared/account.js'
import { deleteUser } from '../auth/store.js'
import { blocks } from '../blocks/schema.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { getProfile, peopleListing } from '../profile/service.js'

/** What the app needs to know about its user before it shows anything: their profile, and whether it lets them in. */
export async function getAccount(db: Queryable, userId: string): Promise<AccountSummary> {
  const profile = await getProfile(db, userId)
  return { onboarded: profile?.birthdate != null, profile }
}

/**
 * Deletes the user and, through the foreign keys, every row that belongs to them: their profile,
 * photos and photo bytes, settings, Garden, connections, conversations with their messages,
 * blocks in both directions, devices and sessions. Reports they filed stay, without their name.
 * The people whose lists just lost them are told to refetch.
 */
export function deleteAccount({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const blockers = await tx.select({ id: blocks.blockerId }).from(blocks).where(eq(blocks.blockedId, userId))
    const affected = [...await peopleListing(tx, userId), ...blockers.map(row => row.id)]
    await deleteUser(tx, userId)
    await realtime.publish(tx, affected, { event: 'changed' })
  })
}
