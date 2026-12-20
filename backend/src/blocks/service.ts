import { and, desc, eq, sql } from 'drizzle-orm'
import { users } from '../auth/schema.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockPair } from '../db/locks.js'
import { badRequest, notFound } from '../http/errors.js'
import { profiles } from '../profile/schema.js'
import { revokeContact } from '../rules/connections.js'
import { blocks } from './schema.js'

// A user reads and changes only the blocks they placed themselves. Nothing here looks a block up
// by the person it is placed on, so no answer can tell someone that they have been blocked.

/** Where a page of blocks ends: the sort key of its last block. */
export interface BlockPosition {
  blockedAt: string
  userId: string
}

function refuseSelf(blockerId: string, userId: string) {
  if (blockerId === userId) throw badRequest('invalid_target', 'Choose someone other than yourself.')
}

const blockOn = (blockerId: string, userId: string) => and(eq(blocks.blockerId, blockerId), eq(blocks.blockedId, userId))

/**
 * Whether `blockerId` has blocked `userId`. A block placed the other way round does not show,
 * and an id that belongs to nobody is simply not blocked.
 */
export async function getBlockState(db: Queryable, blockerId: string, userId: string) {
  refuseSelf(blockerId, userId)
  const [block] = await db.select({ userId: blocks.blockedId }).from(blocks).where(blockOn(blockerId, userId))
  return { userId, blocked: block !== undefined }
}

/** The people `blockerId` has blocked, most recent first, from just after `after`. */
export function listBlocks(db: Queryable, blockerId: string, after: BlockPosition | null, limit: number) {
  // The blocker sees the name of whom they blocked: they knew it when they placed the block.
  return db.select({ userId: blocks.blockedId, displayName: profiles.displayName, blockedAt: blocks.createdAt }).from(blocks)
    .leftJoin(profiles, eq(profiles.userId, blocks.blockedId))
    .where(and(
      eq(blocks.blockerId, blockerId),
      after ? sql`(${blocks.createdAt}, ${blocks.blockedId}) < (${after.blockedAt}::timestamptz, ${after.userId}::uuid)` : undefined,
    ))
    .orderBy(desc(blocks.createdAt), desc(blocks.blockedId))
    .limit(limit)
}

/**
 * Blocks `userId`. From then on the two are hidden from each other everywhere (`rules/blocks.ts`),
 * and the request or connection they had is ended for good. Both are told to refetch. Blocking
 * someone who is already blocked changes nothing.
 *
 * Refused with 400 `invalid_target` for oneself and with 404 when no account has that id.
 * Whether that person has blocked the blocker makes no difference to the answer.
 */
export function blockUser({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, blockerId: string, userId: string) {
  refuseSelf(blockerId, userId)
  return db.transaction(async tx => {
    await lockPair(tx, blockerId, userId)
    // Holding the account's row keeps it from being deleted before the block is stored.
    const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('key share')
    if (!account) throw notFound('not_found', 'This account does not exist.')
    const placed = await tx.insert(blocks).values({ blockerId, blockedId: userId }).onConflictDoNothing().returning({ userId: blocks.blockedId })
    if (placed.length > 0) {
      await revokeContact(tx, blockerId, userId)
      await realtime.publish(tx, [blockerId, userId], { event: 'changed' })
    }
    return { userId, blocked: true }
  })
}

/**
 * Lifts the block `blockerId` placed on `userId`, and tells both to refetch. The two may find
 * each other again unless the other one has a block of their own. The connection the block ended
 * stays ended: either may send a new request, which starts it over. Succeeds when there is no
 * block to lift.
 */
export async function unblockUser({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, blockerId: string, userId: string) {
  refuseSelf(blockerId, userId)
  await db.transaction(async tx => {
    await lockPair(tx, blockerId, userId)
    const lifted = await tx.delete(blocks).where(blockOn(blockerId, userId)).returning({ userId: blocks.blockedId })
    if (lifted.length > 0) await realtime.publish(tx, [blockerId, userId], { event: 'changed' })
  })
}
