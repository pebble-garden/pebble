import { vi } from 'vitest'
import { GardenCommandSchema, type Garden, type GardenCommand } from '../../../shared/garden'
import { isLandscapeUpgrade, upgrades, type UpgradeId } from '../../src/features/garden/economy'
import { geodeRocks, isGeode } from '../../src/features/garden/geodes'
import { refusal } from './api-responses'

/** Thursday of a week in which nothing was collected yet. */
export const openRewards: Garden['rewards'] = {
  day: '2026-11-05', nextCheckIn: '2026-11-06T00:00:00.000Z', checkedIn: false, weekStart: '2026-11-02', checkInDays: [],
  weeklyBonus: false, profileClaimed: false,
  social: { connectionsClaimed: 0, connectionAvailable: false, keepInTouchClaimed: false, keepInTouchAvailable: false },
}

type Layout = Pick<Garden, 'owned' | 'positions' | 'costs'>
const layoutOf = ({ owned, positions, costs }: Garden): Layout => structuredClone({ owned, positions, costs })
const total = (costs: Record<string, number>) => Object.values(costs).reduce((sum, cost) => sum + cost, 0)
const without = <Value>(record: Record<string, Value>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))

/**
 * A stand-in for `/api/garden` behind `fetch`: a Garden that starts like a new account's and
 * follows the API's rules for the commands these tests send. It is no proof of those rules; the
 * API's own tests are. `onRead` and `onCommand` answer in its place when set.
 */
export function gardenApi() {
  const state = {
    garden: { revision: 0, balance: 300, owned: [], unlocks: [], positions: {}, costs: {}, canUndo: false, rewards: openRewards } as Garden,
    undo: [] as Layout[],
    onRead: null as ((init: RequestInit) => Promise<Response>) | null,
    onCommand: null as ((command: GardenCommand) => Promise<Response>) | null,
    calls: [] as { method: string; url: string; init: RequestInit; command: GardenCommand | null }[],
  }
  /** What the command makes of the Garden, or the code it is refused with. */
  function run(command: GardenCommand): Partial<Garden> | string {
    const { garden } = state
    const { rewards } = garden
    switch (command.action) {
      case 'check-in': {
        if (rewards.checkedIn) return {}
        const checkInDays = [...rewards.checkInDays, rewards.day]
        const weeklyBonus = rewards.weeklyBonus || checkInDays.length >= 5
        return { balance: garden.balance + 20 + (weeklyBonus && !rewards.weeklyBonus ? 50 : 0), rewards: { ...rewards, checkedIn: true, checkInDays, weeklyBonus } }
      }
      case 'profile-reward':
        return rewards.profileClaimed ? {} : { balance: garden.balance + 100, rewards: { ...rewards, profileClaimed: true } }
      case 'connection-reward':
        if (!rewards.social.connectionAvailable) return 'reward_unavailable'
        return { balance: garden.balance + 30, rewards: { ...rewards, social: { ...rewards.social, connectionAvailable: false, connectionsClaimed: rewards.social.connectionsClaimed + 1 } } }
      case 'keep-in-touch':
        if (!rewards.social.keepInTouchAvailable) return 'reward_unavailable'
        return { balance: garden.balance + 20, rewards: { ...rewards, social: { ...rewards.social, keepInTouchAvailable: false, keepInTouchClaimed: true } } }
      case 'build': {
        const item = upgrades.find(upgrade => upgrade.id === command.itemId)
        if (!item || garden.owned.includes(item.id) || (isGeode(item.id) && !garden.unlocks.includes(item.id))) return 'item_unavailable'
        if (garden.balance < item.cost) return 'insufficient_balance'
        return { balance: garden.balance - item.cost, owned: [...garden.owned, item.id], costs: { ...garden.costs, [item.id]: item.cost } }
      }
      case 'remove':
        if (!garden.owned.includes(command.itemId)) return 'item_unavailable'
        return {
          balance: garden.balance + (garden.costs[command.itemId] ?? 0), owned: garden.owned.filter(id => id !== command.itemId),
          costs: without(garden.costs, command.itemId), positions: without(garden.positions, command.itemId),
        }
      case 'move':
        if (command.itemId !== 'pebble' && (!garden.owned.includes(command.itemId) || isLandscapeUpgrade(command.itemId as UpgradeId))) return 'item_unavailable'
        return { positions: { ...garden.positions, [command.itemId]: command.position } }
      case 'geode': {
        if (garden.balance < 300) return 'insufficient_balance'
        const sealed = geodeRocks.find(rock => !garden.unlocks.includes(rock.id))
        if (!sealed) return 'item_unavailable'
        state.undo = []
        return { balance: garden.balance - 300, unlocks: [...garden.unlocks, sealed.id] }
      }
      case 'reset':
        return { balance: garden.balance + total(garden.costs), owned: [], costs: {}, positions: {} }
      case 'undo': {
        const prior = state.undo.pop()
        if (!prior) return 'nothing_to_undo'
        return { ...prior, balance: garden.balance + total(garden.costs) - total(prior.costs) }
      }
    }
  }
  function answer(command: GardenCommand) {
    if (command.expectedRevision !== state.garden.revision) return refusal(409, 'revision_conflict', 'This changed since you loaded it.')
    const before = layoutOf(state.garden)
    const next = run(command)
    if (typeof next === 'string') return refusal(409, next, 'The Garden does not allow that.')
    const garden = { ...state.garden, ...next, revision: state.garden.revision + 1 }
    const rearranged = ['build', 'remove', 'move', 'reset'].includes(command.action) && JSON.stringify(layoutOf(garden)) !== JSON.stringify(before)
    if (rearranged) state.undo.push(before)
    state.garden = { ...garden, canUndo: state.undo.length > 0 }
    return Response.json(state.garden)
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input), method = init.method ?? 'GET'
    const command = init.body ? GardenCommandSchema.parse(JSON.parse(String(init.body))) : null
    state.calls.push({ method, url, init, command })
    if (method === 'GET' && url === '/api/garden') return state.onRead ? state.onRead(init) : Response.json(state.garden)
    if (method === 'POST' && url === '/api/garden/commands' && command) return state.onCommand ? state.onCommand(command) : answer(command)
    throw new Error(`Unexpected request: ${method} ${url}`)
  }))
  return {
    state,
    /** What the Garden becomes when something else changes it: another device, or a reward becoming available. */
    change(changes: Partial<Garden>) { state.garden = { ...state.garden, ...changes, revision: state.garden.revision + 1 } },
    reads: () => state.calls.filter(call => call.method === 'GET'),
    commands: () => state.calls.flatMap(call => call.command ?? []),
  }
}
