import { and, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { UuidSchema } from '../../../shared/api.js'
import { PushKindSchema, type PushKind } from '../../../shared/push.js'
import { connections } from '../connections/schema.js'
import { conversationParticipants, conversations, messages } from '../conversations/schema.js'
import type { Queryable } from '../db/index.js'
import { contactAllowed, liveConnection } from '../rules/connections.js'
import { inGoodStanding } from '../rules/discovery.js'
import { holds, ref } from '../rules/sql.js'
import { settings } from '../settings/schema.js'
import { pushDevices, pushOutbox } from './schema.js'
import { messageFor, type PushSender } from './sender.js'

// A notification is tried up to five times: when it is queued, then 1, 2, 4 and 8 minutes after
// the failure before it. The fifth failure is the last.
const MAX_ATTEMPTS = 5
const RETRY_BASE_SECONDS = 60
// How long the instance that took a notification has to finish with it. Until then no other
// instance takes it, which is what keeps two of them from sending the same one.
const LEASE_SECONDS = 120
// Sent or not, a notification is deleted this long after it was queued.
const KEEP_DAYS = 3
// A round takes no further notification after this long, so that the next minute's round finds
// it finished.
const ROUND_BUDGET_MS = 45_000

interface Claimed {
  id: number
  userId: string
  kind: PushKind
  ref: string
  attempts: number
  createdAt: Date
}

export interface DispatchResult {
  /** Notifications that reached at least one device. */
  sent: number
  /** Notifications given up: no longer wanted, no device left to send to, or out of attempts. */
  dropped: number
  /** Notifications that will be tried again later. */
  retried: number
  /** Devices the push service no longer knows, now forgotten. */
  removedDevices: number
  /** Why notifications could not be sent, each reason once. */
  failures: string[]
}

/** Deletes notifications past their time, and those whose last attempt was never finished. */
async function prune(db: Queryable) {
  await db.delete(pushOutbox).where(or(
    lt(pushOutbox.createdAt, sql`now() - make_interval(days => ${KEEP_DAYS})`),
    and(isNull(pushOutbox.sentAt), gte(pushOutbox.attempts, MAX_ATTEMPTS), lt(pushOutbox.claimedUntil, sql`now()`)),
  ))
}

/**
 * Takes the oldest notification that is due, for `LEASE_SECONDS`, and counts the attempt. Two
 * instances asking at once get different ones. A kind this version does not know is left for an
 * instance that does.
 */
async function claim(db: Queryable): Promise<Claimed | null> {
  const due = db.select({ id: pushOutbox.id }).from(pushOutbox)
    .where(and(
      isNull(pushOutbox.sentAt),
      lt(pushOutbox.attempts, MAX_ATTEMPTS),
      inArray(pushOutbox.kind, [...PushKindSchema.options]),
      or(isNull(pushOutbox.claimedUntil), lt(pushOutbox.claimedUntil, sql`now()`)),
    ))
    .orderBy(pushOutbox.id).limit(1).for('update', { skipLocked: true })
  const [row] = await db.update(pushOutbox)
    .set({ attempts: sql`${pushOutbox.attempts} + 1`, claimedUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
    .where(inArray(pushOutbox.id, due))
    .returning({ id: pushOutbox.id, userId: pushOutbox.userId, kind: pushOutbox.kind, ref: pushOutbox.ref, attempts: pushOutbox.attempts, createdAt: pushOutbox.createdAt })
  return row ? { ...row, kind: PushKindSchema.parse(row.kind) } : null
}

/** A chat the user may still read holds a message from the other person that they have not read. */
function unreadMessage(userId: string, conversationId: string): SQL<boolean> {
  return sql`exists (
    select 1 from ${conversationParticipants}
    join ${conversations} on ${conversations.id} = ${conversationParticipants.conversationId}
    where ${conversationParticipants.conversationId} = ${conversationId}::uuid and ${conversationParticipants.userId} = ${ref(userId)}
      and ${contactAllowed(conversations.userA, conversations.userB)}
      and exists (
        select 1 from ${messages}
        where ${messages.conversationId} = ${conversationParticipants.conversationId}
          and ${messages.seq} > ${conversationParticipants.lastReadSeq} and ${messages.senderId} <> ${conversationParticipants.userId}))`
}

/** Someone's request to the user, made no earlier than `since`, still waits for an answer. */
function waitingRequest(userId: string, since: Date): SQL<boolean> {
  return sql`exists (
    select 1 from ${connections}
    where ${ref(userId)} in (${connections.userA}, ${connections.userB}) and ${connections.initiatedBy} <> ${ref(userId)}
      and ${connections.status} = 'pending' and ${liveConnection} and ${connections.createdAt} >= ${since.toISOString()}::timestamptz)`
}

/** A request the user sent was accepted no earlier than `since`, and the two are still connected. */
function acceptedRequest(userId: string, since: Date): SQL<boolean> {
  return sql`exists (
    select 1 from ${connections}
    where ${connections.initiatedBy} = ${ref(userId)} and ${connections.status} = 'accepted' and ${liveConnection}
      and ${connections.respondedAt} >= ${since.toISOString()}::timestamptz)`
}

/** Recheck master and category switches at delivery, including changes after enqueue. */
const notificationsOn = (userId: string, kind: PushKind): SQL<boolean> =>
  sql`not exists (select 1 from ${settings} where ${settings.userId} = ${ref(userId)} and not (${settings.notifications} and ${kind === 'message' ? settings.messages : settings.matches}))`

/**
 * Whether a notification still has a point at the moment it would be sent. Between queueing and
 * sending, the person it is about may have been blocked or disconnected, the request withdrawn,
 * or the message read on another screen; the user may have switched notifications off or been
 * banned.
 *
 * A request and its acceptance happen in the transaction that queues their notification, so
 * they carry its time. Asking for that time or later means an older request that still stands
 * does not keep the notification of a newer, withdrawn one alive.
 */
async function stillWanted(db: Queryable, notification: Claimed) {
  const { userId, kind, createdAt } = notification
  let about: SQL<boolean>
  if (kind === 'message') {
    const conversationId = UuidSchema.safeParse(notification.ref)
    if (!conversationId.success) return false
    about = unreadMessage(userId, conversationId.data)
  } else {
    about = kind === 'connection_request' ? waitingRequest(userId, createdAt) : acceptedRequest(userId, createdAt)
  }
  return holds(db, sql`${inGoodStanding(userId)} and ${notificationsOn(userId, kind)} and ${about}`)
}

interface Settled {
  outcome: 'sent' | 'dropped' | 'retried'
  removedDevices: number
  failures: string[]
  /** False when the push service could not be asked at all. */
  reachable: boolean
}

/**
 * Sends a taken notification to every device of its user and settles it: sent once one device
 * took it, tried again later when none did and the push service asked for another try, deleted
 * otherwise. Forgets the devices the push service no longer knows.
 */
async function deliver(db: Queryable, sender: PushSender, notification: Claimed): Promise<Settled> {
  // Only while this attempt is the latest: an instance that outlived its lease changes nothing.
  const mine = and(eq(pushOutbox.id, notification.id), eq(pushOutbox.attempts, notification.attempts))
  const settled: Settled = { outcome: 'dropped', removedDevices: 0, failures: [], reachable: true }
  if (!await stillWanted(db, notification)) {
    await db.delete(pushOutbox).where(mine)
    return settled
  }
  const devices = await db.select({ token: pushDevices.token }).from(pushDevices).where(eq(pushDevices.userId, notification.userId))
  const message = messageFor(notification.kind)
  const answers = await Promise.allSettled(devices.map(async device => sender.send(device.token, message)))

  const gone: string[] = []
  let delivered = false
  answers.forEach((answer, index) => {
    if (answer.status === 'rejected') {
      settled.reachable = false
      settled.failures.push(answer.reason instanceof Error ? answer.reason.message : String(answer.reason))
    } else if (answer.value.outcome === 'retry') settled.failures.push(answer.value.reason)
    else if (answer.value.outcome === 'unregistered') gone.push(devices[index]!.token)
    else delivered = true
  })
  if (gone.length > 0) {
    await db.delete(pushDevices).where(inArray(pushDevices.token, gone))
    settled.removedDevices = gone.length
  }
  if (delivered) {
    await db.update(pushOutbox).set({ sentAt: sql`now()`, claimedUntil: null }).where(mine)
    settled.outcome = 'sent'
  } else if (settled.failures.length > 0 && notification.attempts < MAX_ATTEMPTS) {
    const waitSeconds = RETRY_BASE_SECONDS * 2 ** (notification.attempts - 1)
    await db.update(pushOutbox).set({ claimedUntil: sql`now() + make_interval(secs => ${waitSeconds})` }).where(mine)
    settled.outcome = 'retried'
  } else {
    await db.delete(pushOutbox).where(mine)
  }
  return settled
}

/**
 * Runs one round: deletes old notifications, then takes the due ones oldest first and sends each
 * to every device of its user, until none is left, the round's time is up, or the push service
 * cannot be asked. With no `sender` nothing is taken, and what is queued waits.
 *
 * Several instances may run this at once: a notification is held by one of them at a time.
 */
export async function dispatch(db: Queryable, sender: PushSender | null, clock: () => number = Date.now): Promise<DispatchResult> {
  const result: DispatchResult = { sent: 0, dropped: 0, retried: 0, removedDevices: 0, failures: [] }
  await prune(db)
  if (!sender) return result
  const failures = new Set<string>()
  const deadline = clock() + ROUND_BUDGET_MS
  while (clock() < deadline) {
    const notification = await claim(db)
    if (!notification) break
    const settled = await deliver(db, sender, notification)
    result[settled.outcome] += 1
    result.removedDevices += settled.removedDevices
    for (const failure of settled.failures) failures.add(failure)
    if (!settled.reachable) break
  }
  result.failures = [...failures]
  return result
}
