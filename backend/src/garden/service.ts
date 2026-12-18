import { randomInt } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, eq, gte, inArray, like, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { GARDEN_MAX_BALANCE, type Garden, type GardenCommand, type GardenRewards } from '../../../shared/garden.js'
import { users } from '../auth/schema.js'
import { connections } from '../connections/schema.js'
import type { Deps } from '../context.js'
import { conversations, messages } from '../conversations/schema.js'
import type { Db, Queryable, Tx } from '../db/index.js'
import { lockPair, lockUsers } from '../db/locks.js'
import { conflict, forbidden } from '../http/errors.js'
import { claimRequest } from '../http/idempotency.js'
import { hit, type Limit } from '../http/rate-limit.js'
import { checkRevision } from '../http/revision.js'
import { userIsAdult } from '../rules/age.js'
import { contactAllowed } from '../rules/connections.js'
import { gardenCatalog, isGardenItemId } from './catalog.js'
import { gardenLedger, gardenWallets, type GardenSnapshot } from './schema.js'

// The Garden's economy. A wallet holds a balance and what its owner placed; the ledger records
// every change to the balance under a key, and a key can be paid only once. Days and weeks are
// UTC, and a week starts on Monday.

const STARTING_BALANCE = 300
const DAILY_REWARD = 20
/** Paid once a week, with the check-in that makes five days. */
const WEEKLY_BONUS = 50
const WEEKLY_BONUS_DAYS = 5
const PROFILE_REWARD = 100
const CONNECTION_REWARD = 30
const CONNECTION_REWARDS_A_WEEK = 2
const KEEP_IN_TOUCH_REWARD = 20
const GEODE_COST = 300
const UNDO_DEPTH = 20

/** Commands one user may run in a minute. Only a command that changed the Garden counts. */
const commandsLimit: Limit = { name: 'garden.commands', max: 60, windowSeconds: 60 }

const DAY_MS = 24 * 60 * 60 * 1000
const geodeIds = Object.entries(gardenCatalog).filter(([, item]) => item.geode).map(([id]) => id)

type Wallet = Pick<typeof gardenWallets.$inferSelect, 'balance' | 'revision' | 'owned' | 'unlocks' | 'positions' | 'costs' | 'undo'>
type Change = Omit<Wallet, 'revision'>

const insufficientBalance = () => conflict('insufficient_balance', 'You do not have enough Pebbles for that.')
const itemUnavailable = () => conflict('item_unavailable', 'That item cannot be used this way right now.')
const rewardUnavailable = () => conflict('reward_unavailable', 'That reward cannot be collected right now.')

/** The UTC day of an instant and the Monday of its week, as `YYYY-MM-DD`. */
function calendar(now: Date) {
  const today = now.toISOString().slice(0, 10)
  const midnight = Date.parse(`${today}T00:00:00.000Z`)
  const weekStart = dayAfter(today, -((new Date(midnight).getUTCDay() + 6) % 7))
  return { today, weekStart, weekStartsAt: new Date(`${weekStart}T00:00:00.000Z`) }
}

function dayAfter(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

const total = (costs: Record<string, number>) => Object.values(costs).reduce((sum, cost) => sum + cost, 0)
const without = <Value>(record: Record<string, Value>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
const layoutOf = ({ owned, positions, costs }: Change): GardenSnapshot => ({ owned, positions, costs })

/** The Garden is for confirmed accounts of onboarded adults. */
async function requireAccess(db: Queryable, userId: string) {
  const [account] = await db.select({ confirmed: users.emailVerified, adult: userIsAdult(users.id) }).from(users).where(eq(users.id, userId))
  if (!account?.confirmed || !account.adult) {
    throw forbidden('garden_unavailable', 'Your Garden opens once your email is confirmed and your profile shows you are 18 or over.')
  }
}

/** The user's wallet; the starting balance at revision 0 until their first command. */
async function walletOf(db: Queryable, userId: string): Promise<Wallet> {
  const { balance, revision, owned, unlocks, positions, costs, undo } = gardenWallets
  const [row] = await db.select({ balance, revision, owned, unlocks, positions, costs, undo }).from(gardenWallets).where(eq(gardenWallets.userId, userId))
  return row ?? { balance: STARTING_BALANCE, revision: 0, owned: [], unlocks: [], positions: {}, costs: {}, undo: [] }
}

/**
 * The connections a social reward could be collected for at `now`, lowest id first.
 *
 * Both accounts are confirmed and at least 7 days old, the two are in contact, and since
 * connecting they chatted on two UTC days: days on which both wrote, with each one's messages on
 * those days at least 24 hours apart. For the first reward (`returning` false) the days lie in
 * the last 30 days and the connection was never rewarded. For keeping in touch (`returning`
 * true) the connection was rewarded at least 7 days ago, and the days lie in this week and at
 * least 7 days after that reward.
 */
async function socialCandidates(db: Queryable, userId: string, returning: boolean, now: Date) {
  const actor = alias(users, 'actor')
  const peer = alias(users, 'peer')
  const reward = alias(gardenLedger, 'reward')
  const at = sql`${now.toISOString()}::timestamptz`
  const { rows } = await db.execute<{ peer: string }>(sql`
    with pairs as (
      select ${connections.userA} as user_a, ${connections.userB} as user_b,
        case when ${connections.userA} = ${userId}::uuid then ${connections.userB} else ${connections.userA} end as peer,
        coalesce(${connections.respondedAt}, ${connections.createdAt}) as connected_at
      from ${connections}
      where ${userId}::uuid in (${connections.userA}, ${connections.userB})
    ), eligible as (
      select pairs.peer, ${conversations.id} as conversation_id,
        greatest(pairs.connected_at, ${returning
          ? sql`${calendar(now).weekStartsAt.toISOString()}::timestamptz, ${reward.createdAt} + interval '7 days'`
          : sql`${at} - interval '30 days'`}) as since
      from pairs
      join ${users} as ${actor} on ${actor.id} = ${userId}::uuid and ${actor.emailVerified} and ${actor.createdAt} <= ${at} - interval '7 days'
      join ${users} as ${peer} on ${peer.id} = pairs.peer and ${peer.emailVerified} and ${peer.createdAt} <= ${at} - interval '7 days'
      join ${conversations} on ${conversations.userA} = pairs.user_a and ${conversations.userB} = pairs.user_b
      left join ${gardenLedger} as ${reward} on ${reward.userId} = ${userId}::uuid and ${reward.key} = 'connection:' || pairs.peer
      where ${contactAllowed(userId, sql`pairs.peer`)}
        and ${returning ? sql`${reward.createdAt} <= ${at} - interval '7 days'` : sql`${reward.key} is null`}
    ), days as (
      select eligible.peer,
        min(${messages.createdAt}) filter (where ${messages.senderId} = ${userId}::uuid) as first_mine,
        max(${messages.createdAt}) filter (where ${messages.senderId} = ${userId}::uuid) as last_mine,
        min(${messages.createdAt}) filter (where ${messages.senderId} = eligible.peer) as first_theirs,
        max(${messages.createdAt}) filter (where ${messages.senderId} = eligible.peer) as last_theirs
      from eligible
      join ${messages} on ${messages.conversationId} = eligible.conversation_id
        and ${messages.createdAt} >= eligible.since and ${messages.createdAt} <= ${at}
      group by eligible.peer, (${messages.createdAt} at time zone 'UTC')::date
      having count(distinct ${messages.senderId}) = 2
    )
    select peer from days group by peer
    having count(*) >= 2
      and max(last_mine) - min(first_mine) >= interval '24 hours'
      and max(last_theirs) - min(first_theirs) >= interval '24 hours'
    order by peer`)
  return rows.map(row => row.peer)
}

async function rewardsOf(db: Queryable, userId: string, now: Date): Promise<GardenRewards> {
  const { today, weekStart, weekStartsAt } = calendar(now)
  const week = Array.from({ length: 7 }, (_, index) => dayAfter(weekStart, index))
  const rows = await db.select({ key: gardenLedger.key }).from(gardenLedger).where(and(eq(gardenLedger.userId, userId), or(
    inArray(gardenLedger.key, ['profile', `weekly:${weekStart}`, `touch:${weekStart}`, ...week.map(day => `daily:${day}`)]),
    and(like(gardenLedger.key, 'connection:%'), gte(gardenLedger.createdAt, weekStartsAt)),
  )))
  const paid = new Set(rows.map(row => row.key))
  const connectionsClaimed = rows.filter(row => row.key.startsWith('connection:')).length
  const keepInTouchClaimed = paid.has(`touch:${weekStart}`)
  return {
    day: today,
    nextCheckIn: `${dayAfter(today, 1)}T00:00:00.000Z`,
    checkedIn: paid.has(`daily:${today}`),
    weekStart,
    checkInDays: week.filter(day => paid.has(`daily:${day}`)),
    weeklyBonus: paid.has(`weekly:${weekStart}`),
    profileClaimed: paid.has('profile'),
    social: {
      connectionsClaimed,
      connectionAvailable: connectionsClaimed < CONNECTION_REWARDS_A_WEEK && (await socialCandidates(db, userId, false, now)).length > 0,
      keepInTouchClaimed,
      keepInTouchAvailable: !keepInTouchClaimed && (await socialCandidates(db, userId, true, now)).length > 0,
    },
  }
}

async function gardenOf(db: Queryable, userId: string, now: Date): Promise<Garden> {
  const { revision, balance, owned, unlocks, positions, costs, undo } = await walletOf(db, userId)
  return { revision, balance, owned, unlocks, positions, costs, canUndo: undo.length > 0, rewards: await rewardsOf(db, userId, now) }
}

/** The user's Garden. Reading it changes nothing: a user who never ran a command has no wallet row. */
export async function getGarden(db: Db, userId: string): Promise<Garden> {
  const now = new Date()
  // One snapshot, so that a command committing meanwhile cannot show through in part.
  return db.transaction(async tx => {
    await requireAccess(tx, userId)
    return gardenOf(tx, userId, now)
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

/** Pays `amount` under a ledger key. Returns what that added to the balance: nothing when the key was paid before. */
async function pay(tx: Tx, userId: string, key: string, amount: number, now: Date) {
  const paid = await tx.insert(gardenLedger).values({ userId, key, amount, createdAt: now }).onConflictDoNothing().returning({ key: gardenLedger.key })
  return paid.length > 0 ? amount : 0
}

/** What a command that rearranges the Garden leaves of it, or the refusal when the Garden does not allow it. */
function rearrange(wallet: Change, command: Extract<GardenCommand, { action: 'build' | 'remove' | 'move' | 'geode' | 'reset' | 'undo' }>): Change {
  switch (command.action) {
    case 'build': {
      const { itemId } = command
      const item = isGardenItemId(itemId) ? gardenCatalog[itemId] : null
      if (!item || wallet.owned.includes(itemId) || (item.geode && !wallet.unlocks.includes(itemId))) throw itemUnavailable()
      if (wallet.balance < item.cost) throw insufficientBalance()
      return { ...wallet, balance: wallet.balance - item.cost, owned: [...wallet.owned, itemId], costs: { ...wallet.costs, [itemId]: item.cost } }
    }
    case 'remove': {
      const { itemId } = command
      if (!wallet.owned.includes(itemId)) throw itemUnavailable()
      return {
        ...wallet,
        balance: wallet.balance + (wallet.costs[itemId] ?? 0),
        owned: wallet.owned.filter(id => id !== itemId),
        costs: without(wallet.costs, itemId),
        positions: without(wallet.positions, itemId),
      }
    }
    case 'move': {
      const { itemId } = command
      // The Pebble itself is always there to move; anything else has to be placed and movable.
      const movable = itemId === 'pebble' || (isGardenItemId(itemId) && gardenCatalog[itemId].movable && wallet.owned.includes(itemId))
      if (!movable) throw itemUnavailable()
      return { ...wallet, positions: { ...wallet.positions, [itemId]: command.position } }
    }
    case 'geode': {
      if (wallet.balance < GEODE_COST) throw insufficientBalance()
      const sealed = geodeIds.filter(id => !wallet.unlocks.includes(id))
      if (sealed.length === 0) throw itemUnavailable()
      // Opening a geode cannot be undone, and neither can anything before it.
      return { ...wallet, balance: wallet.balance - GEODE_COST, unlocks: [...wallet.unlocks, sealed[randomInt(sealed.length)]!], undo: [] }
    }
    case 'reset':
      // Opened geodes stay opened; placing one again is free.
      return { ...wallet, balance: wallet.balance + total(wallet.costs), owned: [], costs: {}, positions: {} }
    case 'undo': {
      const prior = wallet.undo.at(-1)
      if (!prior) throw conflict('nothing_to_undo', 'There is nothing to undo.')
      // Only the layout goes back. What was earned or spent on geodes since stays as it is.
      const balance = wallet.balance + total(wallet.costs) - total(prior.costs)
      if (balance < 0) throw insufficientBalance()
      return { ...wallet, ...prior, balance, undo: wallet.undo.slice(0, -1) }
    }
  }
}

/** Applies a command to the wallet as it stands and books what it earns or costs. */
async function apply(tx: Tx, userId: string, wallet: Change, input: GardenCommand, peer: string | null, now: Date): Promise<Change> {
  const { today, weekStart, weekStartsAt } = calendar(now)
  const earn = async (key: string, amount: number) => ({ ...wallet, balance: wallet.balance + await pay(tx, userId, key, amount, now) })
  switch (input.action) {
    case 'check-in': {
      const checkedIn = await earn(`daily:${today}`, DAILY_REWARD)
      const days = await tx.$count(gardenLedger, and(eq(gardenLedger.userId, userId),
        inArray(gardenLedger.key, Array.from({ length: 7 }, (_, index) => `daily:${dayAfter(weekStart, index)}`))))
      if (days < WEEKLY_BONUS_DAYS) return checkedIn
      return { ...checkedIn, balance: checkedIn.balance + await pay(tx, userId, `weekly:${weekStart}`, WEEKLY_BONUS, now) }
    }
    case 'profile-reward':
      return earn('profile', PROFILE_REWARD)
    case 'connection-reward':
    case 'keep-in-touch': {
      const returning = input.action === 'keep-in-touch'
      const claimed = returning
        ? await tx.$count(gardenLedger, and(eq(gardenLedger.userId, userId), eq(gardenLedger.key, `touch:${weekStart}`))) > 0
        : await tx.$count(gardenLedger, and(eq(gardenLedger.userId, userId), like(gardenLedger.key, 'connection:%'), gte(gardenLedger.createdAt, weekStartsAt))) >= CONNECTION_REWARDS_A_WEEK
      // The peer was picked before the pair was locked; under the lock they must still qualify.
      if (claimed || !peer || !(await socialCandidates(tx, userId, returning, now)).includes(peer)) throw rewardUnavailable()
      return returning ? earn(`touch:${weekStart}`, KEEP_IN_TOUCH_REWARD) : earn(`connection:${peer}`, CONNECTION_REWARD)
    }
    default: {
      const next = rearrange(wallet, input)
      const undoable = input.action === 'build' || input.action === 'remove' || input.action === 'move' || input.action === 'reset'
      const changed = undoable && !isDeepStrictEqual(layoutOf(wallet), layoutOf(next))
      if (next.balance !== wallet.balance) {
        await tx.insert(gardenLedger).values({ userId, key: `action:${input.requestId}`, amount: next.balance - wallet.balance, createdAt: now })
      }
      return changed ? { ...next, undo: [...next.undo, layoutOf(wallet)].slice(-UNDO_DEPTH) } : next
    }
  }
}

/**
 * Runs one Garden command and answers with the Garden after it. A command sent again under the
 * same `requestId` changes nothing and answers with the Garden as it is now.
 *
 * Refused with 403 `garden_unavailable` for an account that may not have a Garden, 409
 * `revision_conflict` when the Garden changed since the client read it, 429 after 60 commands in
 * a minute, and 409 `insufficient_balance`, `item_unavailable`, `reward_unavailable`,
 * `nothing_to_undo` or `balance_limit` when the Garden does not allow the command.
 *
 * Takes the user's lock, and for a social reward the pair's lock with the rewarded peer first.
 */
export function runGardenCommand({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: GardenCommand): Promise<Garden> {
  const now = new Date()
  return db.transaction(async tx => {
    await requireAccess(tx, userId)
    // A social reward decides something about two people, so it waits for whatever else is
    // deciding about them, a block for one.
    const social = input.action === 'connection-reward' || input.action === 'keep-in-touch'
    const peer = social ? (await socialCandidates(tx, userId, input.action === 'keep-in-touch', now))[0] ?? null : null
    if (peer) await lockPair(tx, userId, peer)
    await lockUsers(tx, userId)

    const { requestId, ...command } = input
    if (await claimRequest(tx, { userId, scope: 'garden', requestId, command }) === 'new') {
      const { revision, ...wallet } = await walletOf(tx, userId)
      checkRevision(revision, input.expectedRevision)
      await hit(tx, commandsLimit, userId)
      const opened = await tx.insert(gardenWallets).values({ userId, balance: STARTING_BALANCE }).onConflictDoNothing().returning({ userId: gardenWallets.userId })
      if (opened.length > 0) await tx.insert(gardenLedger).values({ userId, key: 'welcome', amount: STARTING_BALANCE, createdAt: now })

      const next = await apply(tx, userId, wallet, input, peer, now)
      if (next.balance > GARDEN_MAX_BALANCE) throw conflict('balance_limit', 'Your Garden cannot hold more Pebbles.')
      await tx.update(gardenWallets).set({ ...next, revision: revision + 1 }).where(eq(gardenWallets.userId, userId))
      await realtime.publish(tx, [userId], { event: 'changed' })
    }
    return gardenOf(tx, userId, now)
  })
}
