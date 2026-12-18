import { sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { notBlocked } from '../rules/blocks.js'
import { holds } from '../rules/sql.js'
import { pushDevices, pushOutbox } from './schema.js'

/** What a push notification can be about. */
export type PushAlert =
  | { kind: 'message', conversationId: string }
  | { kind: 'connection_request' }
  | { kind: 'connection_accepted' }

/**
 * Asks for a push notification to `userId` about something `fromUserId` did. Call it in the
 * transaction that made the change, so the notification is queued only if the change is kept.
 *
 * Nothing is queued when the user has no registered device, when either of the two has blocked
 * the other, or while a notification of the same kind about the same thing is still waiting to
 * be sent. Returns whether one was queued. The dispatcher sends what is queued.
 */
export async function notifyUser(db: Queryable, userId: string, fromUserId: string, alert: PushAlert) {
  const reachable = await holds(db, sql`exists (select 1 from ${pushDevices} where ${pushDevices.userId} = ${userId}) and ${notBlocked(userId, fromUserId)}`)
  if (!reachable) return false
  const queued = await db.insert(pushOutbox)
    .values({ userId, kind: alert.kind, ref: alert.kind === 'message' ? alert.conversationId : '' })
    .onConflictDoNothing({ target: [pushOutbox.userId, pushOutbox.kind, pushOutbox.ref], where: sql`sent_at is null` })
    .returning({ id: pushOutbox.id })
  return queued.length > 0
}
