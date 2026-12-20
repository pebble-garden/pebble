import { and, eq, inArray, like } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { users } from '../src/auth/schema.js'
import { blocks } from '../src/blocks/schema.js'
import { connections } from '../src/connections/schema.js'
import { conversations, messages } from '../src/conversations/schema.js'
import { lockPair } from '../src/db/locks.js'
import { gardenLedger, gardenWallets } from '../src/garden/schema.js'
import { idempotencyKeys } from '../src/http/schema.js'
import { revokeContact } from '../src/rules/connections.js'
import { createFixtures, turns, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

// The API's clock stands still on the Wednesday evening of the current week, so that the week
// has days before and after "now" on whatever day the tests run.
const monday = (() => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - ((now.getUTCDay() + 6) % 7) * DAY
})()
const NOW = new Date(monday + 2 * DAY + 18 * HOUR)
/** A day of this week as the API writes it: 0 is Monday, 2 is today, -1 is last Sunday. */
const day = (offset: number) => new Date(monday + offset * DAY).toISOString().slice(0, 10)
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * DAY - hours * HOUR)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

type Fields = Record<string, unknown>

const read = (user: TestUser) => h.request('GET', '/api/garden', { token: user.token })
const garden = async (user: TestUser) => (await read(user)).body
const send = (user: TestUser, body: Fields) => h.request('POST', '/api/garden/commands', { token: user.token, body })
const command = (expectedRevision: number, action: string, fields: Fields = {}) => ({ requestId: crypto.randomUUID(), expectedRevision, action, ...fields })

/** Runs a command against the Garden as it is now, the way the app does. */
async function act(user: TestUser, action: string, fields: Fields = {}) {
  return send(user, command((await garden(user)).revision, action, fields))
}

/** Gives a user a wallet as an earlier command would have left it. */
const wallet = (user: TestUser, values: Partial<typeof gardenWallets.$inferInsert>) =>
  h.db.insert(gardenWallets).values({ userId: user.id, revision: 1, ...values })

const paid = (user: TestUser, key: string, amount: number, createdAt = NOW) =>
  h.db.insert(gardenLedger).values({ userId: user.id, key, amount, createdAt })

async function ledger(user: TestUser) {
  const rows = await h.db.select().from(gardenLedger).where(eq(gardenLedger.userId, user.id))
  return Object.fromEntries(rows.map(row => [row.key, row.amount]))
}

const fresh = {
  revision: 0, balance: 300, owned: [], unlocks: [], positions: {}, costs: {}, canUndo: false,
  rewards: {
    day: day(2), nextCheckIn: `${day(3)}T00:00:00.000Z`, checkedIn: false, weekStart: day(0), checkInDays: [], weeklyBonus: false, profileClaimed: false,
    social: { connectionsClaimed: 0, connectionAvailable: false, keepInTouchClaimed: false, keepInTouchAvailable: false },
  },
}

describe('GET /api/garden', () => {
  it('shows a user who never ran a command 300 Pebbles at revision 0, and writes nothing', async () => {
    const user = await f.onboarded()
    const shown = await read(user)
    expect(shown.status).toBe(200)
    expect(shown.body).toEqual(fresh)
    expect(await h.db.select().from(gardenWallets)).toEqual([])
    expect(await h.db.select().from(gardenLedger)).toEqual([])
  })

  it('shows each user their own Garden', async () => {
    const [one, other] = [await f.onboarded(), await f.onboarded()]
    await act(one, 'build', { itemId: 'bench' })
    expect(await garden(one)).toMatchObject({ revision: 1, balance: 285, owned: ['bench'] })
    expect(await garden(other)).toEqual(fresh)
  })

  it('refuses a request without a session', async () => {
    const shown = await h.request('GET', '/api/garden')
    expect(shown.status).toBe(401)
    expect(shown.body.error.code).toBe('unauthenticated')
  })
})

describe('who has a Garden', () => {
  it('is not an account whose email is unconfirmed, a user who has not onboarded, or a minor', async () => {
    const unconfirmed = await f.onboarded()
    await h.db.update(users).set({ emailVerified: false }).where(eq(users.id, unconfirmed.id))
    for (const user of [unconfirmed, await h.user(), await f.onboarded({ birthdate: turns(17) })]) {
      for (const refused of [await read(user), await send(user, command(0, 'check-in'))]) {
        expect(refused.status).toBe(403)
        expect(refused.body.error.code).toBe('garden_unavailable')
      }
    }
    expect(await h.db.select().from(gardenWallets)).toEqual([])
  })
})

describe('POST /api/garden/commands', () => {
  it('opens the wallet with the first command, at revision 1, and books the starting balance', async () => {
    const user = await f.onboarded()
    const build = command(0, 'build', { itemId: 'bench' })
    const built = await send(user, build)
    expect(built.status).toBe(200)
    expect(built.body).toMatchObject({ revision: 1, balance: 285, owned: ['bench'], costs: { bench: 15 }, canUndo: true })
    expect(await garden(user)).toEqual(built.body)
    expect(await h.db.select().from(gardenWallets)).toMatchObject([{ userId: user.id, revision: 1, balance: 285 }])
    expect(await ledger(user)).toEqual({ welcome: 300, [`action:${build.requestId}`]: -15 })
  })

  it('leaves no wallet behind when the first command is refused', async () => {
    const user = await f.onboarded()
    expect((await act(user, 'remove', { itemId: 'bench' })).status).toBe(409)
    expect(await h.db.select().from(gardenWallets)).toEqual([])
    expect(await h.db.select().from(idempotencyKeys)).toEqual([])
    expect(await garden(user)).toEqual(fresh)
  })

  it('refuses a body that is not exactly one command', async () => {
    const user = await f.onboarded()
    const ok = command(0, 'build', { itemId: 'bench' })
    const bodies = [
      { ...ok, amount: 500 },
      { ...ok, requestId: 'not-a-uuid' },
      { ...ok, expectedRevision: -1 },
      { ...ok, expectedRevision: 1.5 },
      { ...ok, action: 'demo-funds' },
      { ...ok, itemId: '' },
      { ...ok, itemId: 'x'.repeat(41) },
      { ...ok, position: { x: 1, y: 1 } },
      command(0, 'build'),
      command(0, 'check-in', { itemId: 'bench' }),
      command(0, 'connection-reward', { peer: user.id }),
      command(0, 'move', { itemId: 'pebble' }),
      command(0, 'move', { itemId: 'pebble', position: { x: 1449, y: 0 } }),
      command(0, 'move', { itemId: 'pebble', position: { x: 0, y: -1 } }),
      command(0, 'move', { itemId: 'pebble', position: { x: 0, y: 0, z: 0 } }),
      command(0, 'move', { itemId: 'pebble', position: { x: '10', y: 0 } }),
      { requestId: ok.requestId, action: 'reset' },
    ]
    for (const body of bodies) {
      const refused = await send(user, body)
      expect(refused.status, JSON.stringify(body)).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    expect(await garden(user)).toEqual(fresh)
  })

  it('refuses a request without a session', async () => {
    const refused = await h.request('POST', '/api/garden/commands', { body: command(0, 'check-in') })
    expect(refused.status).toBe(401)
    expect(refused.body.error.code).toBe('unauthenticated')
  })

  it('changes only the signed-in user’s Garden', async () => {
    const [one, other] = [await f.onboarded(), await f.onboarded()]
    await act(one, 'check-in')
    expect((await garden(one)).balance).toBe(320)
    expect(await garden(other)).toEqual(fresh)
    expect(await ledger(other)).toEqual({})
  })
})

describe('the daily check-in', () => {
  it('pays 20 once a UTC day', async () => {
    const user = await f.onboarded()
    const first = await act(user, 'check-in')
    expect(first.body).toMatchObject({ revision: 1, balance: 320, canUndo: false, rewards: { checkedIn: true, checkInDays: [day(2)], weeklyBonus: false } })

    const again = await act(user, 'check-in')
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ revision: 2, balance: 320 })

    vi.setSystemTime(new Date(NOW.getTime() + DAY))
    expect((await garden(user)).rewards).toMatchObject({ day: day(3), nextCheckIn: `${day(4)}T00:00:00.000Z`, checkedIn: false, checkInDays: [day(2)] })
    expect((await act(user, 'check-in')).body).toMatchObject({ revision: 3, balance: 340, rewards: { checkedIn: true, checkInDays: [day(2), day(3)] } })
    expect(await ledger(user)).toEqual({ welcome: 300, [`daily:${day(2)}`]: 20, [`daily:${day(3)}`]: 20 })
  })

  it('adds 50 once with the fifth day of a week', async () => {
    const user = await f.onboarded()
    await wallet(user, { balance: 380 })
    for (const offset of [-7, -6, -5, -4, -3, -2, -1, 0, 1, 3]) await paid(user, `daily:${day(offset)}`, 20)

    // Seven days of last week count for nothing, and three days of this week are not five.
    expect((await garden(user)).rewards).toMatchObject({ checkInDays: [day(0), day(1), day(3)], weeklyBonus: false })
    expect((await act(user, 'check-in')).body).toMatchObject({ balance: 400, rewards: { checkInDays: [day(0), day(1), day(2), day(3)], weeklyBonus: false } })

    vi.setSystemTime(new Date(NOW.getTime() + 2 * DAY))
    const fifth = await act(user, 'check-in')
    expect(fifth.body).toMatchObject({ balance: 470, rewards: { checkInDays: [day(0), day(1), day(2), day(3), day(4)], weeklyBonus: true } })
    expect(await ledger(user)).toMatchObject({ [`daily:${day(4)}`]: 20, [`weekly:${day(0)}`]: 50 })

    vi.setSystemTime(new Date(NOW.getTime() + 3 * DAY))
    expect((await act(user, 'check-in')).body).toMatchObject({ balance: 490, rewards: { weeklyBonus: true } })
  })

  it('starts a new week on Monday', async () => {
    const user = await f.onboarded()
    await act(user, 'check-in')
    vi.setSystemTime(new Date(monday + 7 * DAY + HOUR))
    expect((await garden(user)).rewards).toMatchObject({ day: day(7), weekStart: day(7), checkedIn: false, checkInDays: [] })
    vi.setSystemTime(new Date(monday + 6 * DAY + 23 * HOUR))
    expect((await garden(user)).rewards).toMatchObject({ day: day(6), weekStart: day(0), checkInDays: [day(2)] })
  })
})

describe('the onboarding reward', () => {
  it('pays 100 once', async () => {
    const user = await f.onboarded()
    expect((await garden(user)).rewards.profileClaimed).toBe(false)
    expect((await act(user, 'profile-reward')).body).toMatchObject({ revision: 1, balance: 400, rewards: { profileClaimed: true } })
    expect((await act(user, 'profile-reward')).body).toMatchObject({ revision: 2, balance: 400 })
    expect(await ledger(user)).toEqual({ welcome: 300, profile: 100 })
  })
})

describe('building', () => {
  it('charges each item its price and remembers what was paid', async () => {
    const prices = {
      'flowers': 10, 'bench': 15, 'lanterns': 20, 'picnic': 25, 'bridge': 30, 'garden': 40, 'cafe': 55, 'stage': 70, 'cottage': 90, 'hall': 120, 'cave': 150,
      'garnet': 300, 'sapphire': 300, 'emerald': 300, 'citrine': 300,
      'grass-detail': 20, 'flower-meadow': 25, 'shrubs': 30, 'rock-formation': 35, 'walkway': 45, 'tree-cluster': 60, 'river': 80,
    }
    const user = await f.onboarded()
    await wallet(user, { balance: 3000 })
    let { revision, balance } = await garden(user)
    for (const [itemId, price] of Object.entries(prices)) {
      const built = await send(user, command(revision, 'build', { itemId }))
      expect(built.body.balance, itemId).toBe(balance - price)
      expect(built.body.costs[itemId], itemId).toBe(price)
      ;({ revision, balance } = built.body)
    }
    expect((await garden(user)).owned).toEqual(Object.keys(prices))
    expect(balance).toBe(3000 - 2120)
  })

  it('refuses an item the catalog does not have, one already placed, and a geode that was not opened', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'bench' })
    for (const itemId of ['castle', 'pebble', 'bench', 'amethyst']) {
      const refused = await act(user, 'build', { itemId })
      expect(refused.status, itemId).toBe(409)
      expect(refused.body.error.code, itemId).toBe('item_unavailable')
    }
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 285, owned: ['bench'] })
  })

  it('refuses what the balance cannot pay for', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'garnet' })
    const refused = await act(user, 'build', { itemId: 'flowers' })
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('insufficient_balance')
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 0, owned: ['garnet'] })
  })
})

describe('removing and resetting', () => {
  it('refunds what an item cost and forgets where it stood', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'hall' })
    await act(user, 'move', { itemId: 'hall', position: { x: 10, y: 20 } })
    const removed = await act(user, 'remove', { itemId: 'hall' })
    expect(removed.body).toMatchObject({ revision: 3, balance: 300, owned: [], costs: {}, positions: {} })

    const again = await act(user, 'remove', { itemId: 'hall' })
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('item_unavailable')
  })

  it('refunds the price paid, not the price asked now', async () => {
    const user = await f.onboarded()
    await wallet(user, { balance: 100, owned: ['bench', 'river'], costs: { bench: 40 } })
    expect((await act(user, 'remove', { itemId: 'bench' })).body.balance).toBe(140)
    expect((await act(user, 'remove', { itemId: 'river' })).body.balance).toBe(140)
  })

  it('resets to an empty Garden with everything refunded, as often as asked', async () => {
    const user = await f.onboarded()
    await act(user, 'check-in')
    await act(user, 'build', { itemId: 'hall' })
    await act(user, 'build', { itemId: 'bench' })
    await act(user, 'move', { itemId: 'pebble', position: { x: 700, y: 600 } })
    const reset = await act(user, 'reset')
    expect(reset.body).toMatchObject({ balance: 320, owned: [], costs: {}, positions: {}, canUndo: true })
    expect((await act(user, 'reset')).body).toMatchObject({ revision: reset.body.revision + 1, balance: 320, owned: [] })
    const booked = await ledger(user)
    expect(Object.values(booked).reduce((sum, amount) => sum + amount, 0)).toBe(320)
  })
})

describe('moving', () => {
  it('moves the Pebble, and an item that is placed and movable', async () => {
    const user = await f.onboarded()
    expect((await act(user, 'move', { itemId: 'pebble', position: { x: 0, y: 0 } })).body).toMatchObject({ balance: 300, positions: { pebble: { x: 0, y: 0 } } })
    await act(user, 'build', { itemId: 'hall' })
    const moved = await act(user, 'move', { itemId: 'hall', position: { x: 1448, y: 1086 } })
    expect(moved.body.positions).toEqual({ pebble: { x: 0, y: 0 }, hall: { x: 1448, y: 1086 } })
    // Moving costs nothing, so only the starting balance and the purchase are booked.
    expect(Object.values(await ledger(user))).toEqual([300, -120])
  })

  it('refuses landscape, an item that is not placed and an unknown one', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'river' })
    for (const itemId of ['river', 'hall', 'castle']) {
      const refused = await act(user, 'move', { itemId, position: { x: 5, y: 5 } })
      expect(refused.status, itemId).toBe(409)
      expect(refused.body.error.code, itemId).toBe('item_unavailable')
    }
    expect((await garden(user)).positions).toEqual({})
  })
})

describe('undo', () => {
  it('puts the layout back and keeps what was earned since', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'bench' })
    await act(user, 'check-in')
    const undone = await act(user, 'undo')
    expect(undone.body).toMatchObject({ balance: 320, owned: [], costs: {}, canUndo: false })

    const empty = await act(user, 'undo')
    expect(empty.status).toBe(409)
    expect(empty.body.error.code).toBe('nothing_to_undo')
  })

  it('steps back through builds, moves, removals and resets', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'hall' })
    await act(user, 'move', { itemId: 'hall', position: { x: 1, y: 2 } })
    await act(user, 'reset')
    expect((await act(user, 'undo')).body).toMatchObject({ balance: 180, owned: ['hall'], positions: { hall: { x: 1, y: 2 } } })
    expect((await act(user, 'undo')).body).toMatchObject({ balance: 180, owned: ['hall'], positions: {} })
    await act(user, 'remove', { itemId: 'hall' })
    expect((await act(user, 'undo')).body).toMatchObject({ balance: 180, owned: ['hall'], costs: { hall: 120 } })
    expect((await act(user, 'undo')).body).toMatchObject({ balance: 300, owned: [], canUndo: false })
  })

  it('has nothing to put back after a command that changed nothing', async () => {
    const user = await f.onboarded()
    expect((await act(user, 'reset')).body).toMatchObject({ revision: 1, canUndo: false })
    await act(user, 'move', { itemId: 'pebble', position: { x: 3, y: 4 } })
    await act(user, 'move', { itemId: 'pebble', position: { x: 3, y: 4 } })
    await act(user, 'undo')
    expect(await garden(user)).toMatchObject({ positions: {}, canUndo: false })
  })

  it('remembers the last twenty layouts', async () => {
    const user = await f.onboarded()
    let revision = 0
    for (let x = 1; x <= 22; x++) revision = (await send(user, command(revision, 'move', { itemId: 'pebble', position: { x, y: 0 } }))).body.revision
    for (let step = 1; step <= 20; step++) {
      const undone = await send(user, command(revision, 'undo'))
      expect(undone.body.positions.pebble.x).toBe(22 - step)
      revision = undone.body.revision
    }
    const refused = await send(user, command(revision, 'undo'))
    expect(refused.body.error.code).toBe('nothing_to_undo')
    expect((await garden(user)).positions).toEqual({ pebble: { x: 2, y: 0 } })
  })

  it('refuses a layout the balance cannot pay for', async () => {
    const user = await f.onboarded()
    await wallet(user, { balance: 10, undo: [{ owned: ['hall'], positions: {}, costs: { hall: 120 } }] })
    const refused = await act(user, 'undo')
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('insufficient_balance')
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 10, canUndo: true })
  })
})

describe('geodes', () => {
  it('opens each of the four once for 300, then has none left', async () => {
    const user = await f.onboarded()
    await wallet(user, { balance: 1515 })
    await act(user, 'build', { itemId: 'bench' })
    for (let opened = 1; opened <= 4; opened++) {
      const geode = await act(user, 'geode')
      expect(geode.body.balance).toBe(1500 - opened * 300)
      expect(new Set(geode.body.unlocks).size).toBe(opened)
      expect(geode.body.canUndo).toBe(false)
    }
    expect((await garden(user)).unlocks.sort()).toEqual(['amethyst', 'aquamarine', 'pyrite', 'rose-quartz'])

    const fifth = await act(user, 'geode')
    expect(fifth.status).toBe(409)
    expect(fifth.body.error.code).toBe('item_unavailable')
    expect((await garden(user)).balance).toBe(300)
  })

  it('refuses a balance under 300', async () => {
    const user = await f.onboarded()
    await act(user, 'build', { itemId: 'flowers' })
    const refused = await act(user, 'geode')
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('insufficient_balance')
    expect(await garden(user)).toMatchObject({ balance: 290, unlocks: [] })
  })

  it('places an opened geode for free, and keeps it opened through a reset', async () => {
    const user = await f.onboarded()
    const [opened] = (await act(user, 'geode')).body.unlocks
    expect((await act(user, 'build', { itemId: opened })).body).toMatchObject({ balance: 0, owned: [opened], costs: { [opened]: 0 } })
    expect((await act(user, 'reset')).body).toMatchObject({ balance: 0, owned: [], unlocks: [opened] })
    expect((await act(user, 'build', { itemId: opened })).body.owned).toEqual([opened])
    expect((await act(user, 'remove', { itemId: opened })).body).toMatchObject({ balance: 0, owned: [], unlocks: [opened] })
  })
})

describe('the balance', () => {
  it('never passes a million', async () => {
    const user = await f.onboarded()
    await wallet(user, { balance: 999_990 })
    const refused = await act(user, 'check-in')
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('balance_limit')
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 999_990, rewards: { checkedIn: false } })
    expect(await ledger(user)).toEqual({})
  })

  it('is the sum of the ledger', async () => {
    const user = await f.onboarded()
    await act(user, 'check-in')
    await act(user, 'profile-reward')
    await act(user, 'build', { itemId: 'hall' })
    await act(user, 'geode')
    await act(user, 'remove', { itemId: 'hall' })
    const { balance } = await garden(user)
    expect(balance).toBe(120)
    expect(Object.values(await ledger(user)).reduce((sum, amount) => sum + amount, 0)).toBe(balance)
  })
})

describe('a command sent twice', () => {
  it('is applied once and answered with the Garden as it is now', async () => {
    const user = await f.onboarded()
    const build = command(0, 'build', { itemId: 'bench' })
    const first = await send(user, build)
    await act(user, 'check-in')
    const replay = await send(user, build)
    expect(replay.status).toBe(200)
    expect(replay.body).toEqual(await garden(user))
    expect(replay.body).toMatchObject({ revision: 2, balance: 305, owned: ['bench'] })
    expect(first.body.balance).toBe(285)
  })

  it('pays a reward once when both copies arrive together', async () => {
    const user = await f.onboarded()
    const checkIn = command(0, 'check-in')
    const answers = await Promise.all([send(user, checkIn), send(user, checkIn)])
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    expect(answers.map(answer => answer.body.balance)).toEqual([320, 320])
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 320 })
  })

  it('pays a reward once when two different requests ask for it together', async () => {
    const user = await f.onboarded()
    const answers = await Promise.all([send(user, command(0, 'check-in')), send(user, command(0, 'check-in'))])
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 320 })
  })

  it('refuses the same request id for a different command', async () => {
    const user = await f.onboarded()
    const build = command(0, 'build', { itemId: 'bench' })
    await send(user, build)
    for (const other of [{ ...build, itemId: 'hall' }, { ...build, expectedRevision: 1 }, { requestId: build.requestId, expectedRevision: 0, action: 'reset' }]) {
      const refused = await send(user, other)
      expect(refused.status).toBe(409)
      expect(refused.body.error.code).toBe('request_conflict')
    }
    expect(await garden(user)).toMatchObject({ revision: 1, owned: ['bench'] })
  })
})

describe('a command against an older revision', () => {
  it('is refused with the revision the Garden has', async () => {
    const user = await f.onboarded()
    await act(user, 'check-in')
    for (const expectedRevision of [0, 2]) {
      const stale = await send(user, command(expectedRevision, 'build', { itemId: 'bench' }))
      expect(stale.status).toBe(409)
      expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    }
    expect(await garden(user)).toMatchObject({ revision: 1, balance: 320, owned: [] })
  })

  it('lets one of two simultaneous purchases spend the balance', async () => {
    const user = await f.onboarded()
    const answers = await Promise.all([send(user, command(0, 'build', { itemId: 'garnet' })), send(user, command(0, 'build', { itemId: 'cave' }))])
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    expect(answers.find(answer => answer.status === 409)!.body.error.code).toBe('revision_conflict')
    const after = await garden(user)
    expect(after.revision).toBe(1)
    expect(after.owned).toHaveLength(1)
    expect(after.balance).toBe(300 - after.costs[after.owned[0]])
    expect(Object.values(await ledger(user)).reduce((sum, amount) => sum + amount, 0)).toBe(after.balance)
  })
})

describe('sixty commands a minute', () => {
  it('are the most one user runs; the next is refused, and a repeat still gets its answer', async () => {
    const user = await f.onboarded()
    const first = command(0, 'move', { itemId: 'pebble', position: { x: 0, y: 0 } })
    let revision = (await send(user, first)).body.revision
    for (let x = 1; x < 60; x++) revision = (await send(user, command(revision, 'move', { itemId: 'pebble', position: { x, y: 0 } }))).body.revision
    expect(revision).toBe(60)

    const limited = await send(user, command(60, 'check-in'))
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
    expect(limited.headers.get('Retry-After')).toMatch(/^[0-9]+$/)

    const replay = await send(user, first)
    expect(replay.status).toBe(200)
    expect(replay.body).toMatchObject({ revision: 60, balance: 300, rewards: { checkedIn: false } })
  })

  it('do not count a command that was refused', async () => {
    const user = await f.onboarded()
    for (let attempt = 0; attempt < 61; attempt++) expect((await send(user, command(0, 'undo'))).status).toBe(409)
    expect((await send(user, command(0, 'check-in'))).status).toBe(200)
  })
})

describe('the reward for building a connection', () => {
  const pairOf = (a: TestUser, b: TestUser) => (a.id < b.id ? and(eq(connections.userA, a.id), eq(connections.userB, b.id)) : and(eq(connections.userA, b.id), eq(connections.userB, a.id)))

  /** Messages in a chat at the given moments. */
  async function say(conversationId: string, sent: { from: TestUser, at: Date }[]) {
    const [chat] = await h.db.select({ lastSeq: conversations.lastSeq }).from(conversations).where(eq(conversations.id, conversationId))
    if (sent.length === 0) return
    await h.db.insert(messages).values(sent.map((message, index) => ({
      conversationId, seq: chat!.lastSeq + index + 1, senderId: message.from.id, body: 'Hello', clientRequestId: crypto.randomUUID(), createdAt: message.at,
    })))
    await h.db.update(conversations).set({ lastSeq: chat!.lastSeq + sent.length }).where(eq(conversations.id, conversationId))
  }

  /** Two accounts a month old, connected for twenty days, who both wrote at each of the given moments. */
  async function chatting(a: TestUser, b: TestUser, moments = [ago(3), ago(1)]) {
    await h.db.update(users).set({ createdAt: ago(30) }).where(inArray(users.id, [a.id, b.id]))
    const conversationId = await f.connect(a, b)
    await h.db.update(connections).set({ createdAt: ago(20), respondedAt: ago(20) }).where(pairOf(a, b))
    await say(conversationId, moments.flatMap(at => [{ from: a, at }, { from: b, at }]))
    return conversationId
  }

  const claim = (user: TestUser) => act(user, 'connection-reward')
  const social = async (user: TestUser) => (await garden(user)).rewards.social

  async function expectNothingToCollect(user: TestUser, why: string) {
    expect((await social(user)).connectionAvailable, why).toBe(false)
    const refused = await claim(user)
    expect(refused.status, why).toBe(409)
    expect(refused.body.error.code, why).toBe('reward_unavailable')
  }

  it('pays each of the two 30 once, after they chatted on two days', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    expect(await social(a)).toEqual({ connectionsClaimed: 0, connectionAvailable: true, keepInTouchClaimed: false, keepInTouchAvailable: false })

    const paidOut = await claim(a)
    expect(paidOut.status).toBe(200)
    expect(paidOut.body).toMatchObject({ revision: 1, balance: 330, canUndo: false, rewards: { social: { connectionsClaimed: 1, connectionAvailable: false } } })
    expect(await ledger(a)).toEqual({ welcome: 300, [`connection:${b.id}`]: 30 })

    await expectNothingToCollect(a, 'already paid for this connection')
    expect((await claim(b)).body.balance).toBe(330)
    expect(await ledger(b)).toEqual({ welcome: 300, [`connection:${a.id}`]: 30 })
  })

  it('pays once when the same claim arrives twice at the same time', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    const request = command(0, 'connection-reward')
    const answers = await Promise.all([send(a, request), send(a, request)])
    expect(answers.map(answer => answer.body.balance)).toEqual([330, 330])
    expect(await garden(a)).toMatchObject({ revision: 1, balance: 330 })
  })

  it('does not pay again for a connection that ended and began anew, or after the Garden was reset', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    await claim(a)
    await act(a, 'build', { itemId: 'hall' })
    await act(a, 'reset')
    await h.db.delete(connections).where(pairOf(a, b))
    await h.db.insert(connections).values({ userA: a.id < b.id ? a.id : b.id, userB: a.id < b.id ? b.id : a.id, initiatedBy: b.id, mode: 'friends', status: 'accepted', createdAt: ago(20), respondedAt: ago(20) })
    await expectNothingToCollect(a, 'paid before the connection began anew')
    expect((await garden(a)).balance).toBe(330)
  })

  it('pays for the connection with the lowest id first, then for the next', async () => {
    const a = await f.onboarded()
    const peers = [await f.onboarded(), await f.onboarded()]
    for (const peer of peers) await chatting(a, peer)
    const [lower, higher] = peers.map(peer => peer.id).sort()
    await claim(a)
    expect(await ledger(a)).toEqual({ welcome: 300, [`connection:${lower}`]: 30 })
    expect((await claim(a)).body).toMatchObject({ balance: 360, rewards: { social: { connectionsClaimed: 2, connectionAvailable: false } } })
    expect(await ledger(a)).toHaveProperty(`connection:${higher}`, 30)
  })

  it('pays for two connections a week', async () => {
    const a = await f.onboarded()
    for (let peers = 0; peers < 3; peers++) await chatting(a, await f.onboarded())
    await claim(a)
    await claim(a)
    expect((await garden(a)).balance).toBe(360)
    await expectNothingToCollect(a, 'two paid this week')

    // Rewards of an earlier week do not use up this week's two.
    await h.db.update(gardenLedger).set({ createdAt: new Date(monday - 1000) }).where(and(eq(gardenLedger.userId, a.id), like(gardenLedger.key, 'connection:%')))
    expect(await social(a)).toMatchObject({ connectionsClaimed: 0, connectionAvailable: true })
    expect((await claim(a)).body).toMatchObject({ balance: 390, rewards: { social: { connectionsClaimed: 1 } } })
  })

  it('needs two days on which both wrote, a day apart for each', async () => {
    const midnight = new Date(monday + DAY)
    const cases: Record<string, (a: TestUser, b: TestUser) => Promise<unknown>> = {
      'thirty messages each on one day': (a, b) => chatting(a, b, Array.from({ length: 30 }, (_, minute) => ago(0, 1 + minute / 60))),
      'only one of them wrote': async (a, b) => say(await chatting(a, b, []), [ago(3), ago(1)].map(at => ({ from: a, at }))),
      'they wrote on different days': async (a, b) => say(await chatting(a, b, []), [{ from: a, at: ago(3) }, { from: b, at: ago(2) }, { from: a, at: ago(1) }, { from: b, at: ago(0, 2) }]),
      'two minutes around midnight': (a, b) => chatting(a, b, [new Date(midnight.getTime() - 60_000), new Date(midnight.getTime() + 60_000)]),
      'one of them wrote the second day too early': async (a, b) => say(await chatting(a, b, [ago(2, 12)]), [{ from: a, at: ago(1) }, { from: b, at: ago(1, 13) }]),
    }
    for (const [why, arrange] of Object.entries(cases)) {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await arrange(a, b)
      await expectNothingToCollect(a, why)
    }
  })

  it('counts only what was written while connected, in the last thirty days, and not in the future', async () => {
    const cases: Record<string, Date[]> = {
      'more than thirty days ago': [ago(43), ago(41)],
      'one of the two days is too old': [ago(31), ago(1)],
      'before they connected': [ago(23), ago(21)],
      'in the future': [ago(-1), ago(-3)],
    }
    for (const [why, moments] of Object.entries(cases)) {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await chatting(a, b, moments)
      if (why === 'more than thirty days ago' || why === 'one of the two days is too old') {
        await h.db.update(users).set({ createdAt: ago(60) }).where(inArray(users.id, [a.id, b.id]))
        await h.db.update(connections).set({ createdAt: ago(50), respondedAt: ago(50) }).where(pairOf(a, b))
      }
      await expectNothingToCollect(a, why)
    }
  })

  it('needs both accounts confirmed and a week old', async () => {
    const cases: Record<string, (a: TestUser, b: TestUser) => Promise<unknown>> = {
      'the other account is six days old': (_, b) => h.db.update(users).set({ createdAt: ago(6) }).where(eq(users.id, b.id)),
      'their own account is six days old': a => h.db.update(users).set({ createdAt: ago(6) }).where(eq(users.id, a.id)),
      'the other account is unconfirmed': (_, b) => h.db.update(users).set({ emailVerified: false }).where(eq(users.id, b.id)),
    }
    for (const [why, arrange] of Object.entries(cases)) {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await chatting(a, b)
      await arrange(a, b)
      await expectNothingToCollect(a, why)
    }
  })

  it('needs the two to be in contact', async () => {
    const cases: Record<string, (a: TestUser, b: TestUser) => Promise<unknown>> = {
      'the other blocked them': (a, b) => f.block(b, a),
      'they blocked the other': (a, b) => f.block(a, b),
      'the request was never accepted': (a, b) => h.db.update(connections).set({ status: 'pending', respondedAt: null }).where(pairOf(a, b)),
      'they disconnected': (a, b) => h.db.delete(connections).where(pairOf(a, b)),
    }
    for (const [why, arrange] of Object.entries(cases)) {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await chatting(a, b)
      await arrange(a, b)
      await expectNothingToCollect(a, why)
    }
  })

  it('stays lost after a block is lifted', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    await f.block(b, a)
    await h.db.delete(blocks).where(eq(blocks.blockerId, b.id))
    await expectNothingToCollect(a, 'the block ended the connection for good')
  })

  it('lets a block that is being placed win over a claim that waits for it', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    // The block holds the pair's lock while the claim arrives, and commits after it.
    const claimed = await h.db.transaction(async tx => {
      await lockPair(tx, a.id, b.id)
      const answer = send(a, command(0, 'connection-reward'))
      await new Promise(resolve => setTimeout(resolve, 300))
      await tx.insert(blocks).values({ blockerId: b.id, blockedId: a.id })
      await revokeContact(tx, b.id, a.id)
      return { answer }
    })
    const refused = await claimed.answer
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('reward_unavailable')
    expect(await h.db.select().from(gardenWallets)).toEqual([])
  })

  it('is refused against an older revision like any command', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    await act(a, 'check-in')
    const stale = await send(a, command(0, 'connection-reward'))
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await garden(a)).balance).toBe(320)
  })

  it('is not paid past the balance limit', async () => {
    const [a, b] = [await f.onboarded(), await f.onboarded()]
    await chatting(a, b)
    await wallet(a, { balance: 999_980 })
    const refused = await claim(a)
    expect(refused.body.error.code).toBe('balance_limit')
    expect(await ledger(a)).toEqual({})
    expect((await social(a)).connectionAvailable).toBe(true)
  })

  describe('and for keeping in touch', () => {
    const rewardedAt = (user: TestUser, at: Date) =>
      h.db.update(gardenLedger).set({ createdAt: at }).where(and(eq(gardenLedger.userId, user.id), like(gardenLedger.key, 'connection:%')))
    const keepInTouch = (user: TestUser) => act(user, 'keep-in-touch')

    async function expectNothingToCollect(user: TestUser, why: string) {
      expect((await social(user)).keepInTouchAvailable, why).toBe(false)
      const refused = await keepInTouch(user)
      expect(refused.status, why).toBe(409)
      expect(refused.body.error.code, why).toBe('reward_unavailable')
    }

    it('pays 20 once a week for two more days of chatting, a week after the first reward', async () => {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      const conversationId = await chatting(a, b, [ago(10), ago(8)])
      await claim(a)
      await expectNothingToCollect(a, 'the first reward was paid today')

      await rewardedAt(a, ago(14))
      await expectNothingToCollect(a, 'they have not written this week')

      const thisWeek = [new Date(monday + 10 * HOUR), new Date(monday + DAY + 11 * HOUR)]
      await say(conversationId, thisWeek.flatMap(at => [{ from: a, at }, { from: b, at }]))
      // A week after the reward ends an hour after their first exchange of this week.
      await rewardedAt(a, new Date(monday - 7 * DAY + 11 * HOUR))
      await expectNothingToCollect(a, 'one of the two days is within a week of the first reward')

      await rewardedAt(a, ago(14))
      expect(await social(a)).toMatchObject({ keepInTouchClaimed: false, keepInTouchAvailable: true })
      const paidOut = await keepInTouch(a)
      expect(paidOut.status).toBe(200)
      expect(paidOut.body).toMatchObject({ balance: 350, canUndo: false, rewards: { social: { keepInTouchClaimed: true, keepInTouchAvailable: false } } })
      expect(await ledger(a)).toEqual({ welcome: 300, [`connection:${b.id}`]: 30, [`touch:${day(0)}`]: 20 })

      await expectNothingToCollect(a, 'paid this week')
      expect((await garden(a)).balance).toBe(350)
    })

    it('is not paid for a connection that was never rewarded, nor to the one who did not collect', async () => {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await chatting(a, b, [new Date(monday + 10 * HOUR), new Date(monday + DAY + 11 * HOUR)])
      await expectNothingToCollect(a, 'never rewarded')
      await claim(a)
      await rewardedAt(a, ago(14))
      expect((await social(a)).keepInTouchAvailable).toBe(true)
      await expectNothingToCollect(b, 'the other one collected, not they')
    })

    it('is paid again the next week', async () => {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      const conversationId = await chatting(a, b, [new Date(monday + 10 * HOUR), new Date(monday + DAY + 11 * HOUR)])
      await claim(a)
      await rewardedAt(a, ago(14))
      await keepInTouch(a)

      vi.setSystemTime(new Date(NOW.getTime() + 7 * DAY))
      await expectNothingToCollect(a, 'they have not written in the new week')
      const nextWeek = [new Date(monday + 7 * DAY + 10 * HOUR), new Date(monday + 8 * DAY + 11 * HOUR)]
      await say(conversationId, nextWeek.flatMap(at => [{ from: a, at }, { from: b, at }]))
      expect((await keepInTouch(a)).body).toMatchObject({ balance: 370, rewards: { social: { keepInTouchClaimed: true } } })
      expect(await ledger(a)).toMatchObject({ [`touch:${day(0)}`]: 20, [`touch:${day(7)}`]: 20 })
    })

    it('ends with a block', async () => {
      const [a, b] = [await f.onboarded(), await f.onboarded()]
      await chatting(a, b, [new Date(monday + 10 * HOUR), new Date(monday + DAY + 11 * HOUR)])
      await claim(a)
      await rewardedAt(a, ago(14))
      await f.block(a, b)
      await expectNothingToCollect(a, 'blocked')
    })
  })
})
