import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSession } from '../../src/auth/session-store'
import { accountGardenKey, gardenFor, hasGardenReward, refreshGarden, retainGardenFor, updateGarden, useGarden } from '../../src/features/garden/state'
import { deferredResponse, refusal } from './api-responses'
import { gardenApi, openRewards } from './garden-fixture'

// How the Garden's state talks to the API. The API here is a stand-in; its rules are proven by the API's own tests.
const current = vi.hoisted(() => ({ owner: 'gardener' }))
vi.mock('../../src/ui/current', () => ({ useCurrent: () => ({ session: { user: { id: current.owner } } }) }))

const UNCONFIRMED = 'Your Garden could not be confirmed. Refresh before making another change.'
const owner = 'gardener'
let api: ReturnType<typeof gardenApi>
/** Signs `id` in: the session requests go out under, the account the screen is for, and the one Garden that is kept. */
function signIn(id: string) {
  setSession({ user: { id, email: `${id}@example.test` }, access_token: id })
  current.owner = id
  retainGardenFor(id)
}
const heldLock = () => {
  let enter!: () => void
  vi.spyOn(navigator.locks, 'request').mockImplementation((_name, _options, callback) => new Promise(resolve => { enter = () => resolve(callback!({} as Lock)) }))
  return { entered: () => vi.waitFor(() => expect(enter).toBeDefined()), release: () => enter() }
}

beforeEach(() => {
  localStorage.clear()
  api = gardenApi()
  retainGardenFor(null)
  signIn(owner)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: vi.fn((_name: string, _options: LockOptions, callback: () => unknown) => Promise.resolve().then(callback)) } })
})
afterEach(() => { cleanup(); retainGardenFor(null); setSession(null); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('reads the Garden on the session alone, and draws nothing from the device before the account answers', async () => {
  localStorage.setItem(accountGardenKey(owner), JSON.stringify({ balance: 999_999, owned: ['hall'], unlocks: [], positions: {}, costs: {} }))
  expect(gardenFor(owner)).toMatchObject({ community: { balance: 0, owned: [] }, pending: false, error: '' })
  expect(gardenFor(owner).remote).toBeUndefined()
  expect(await refreshGarden(owner)).toMatchObject({ balance: 300, owned: [] })
  expect(api.state.calls).toHaveLength(1)
  expect(api.state.calls[0]).toMatchObject({ method: 'GET', url: '/api/garden' })
  expect(api.state.calls[0]!.init).toMatchObject({ credentials: 'same-origin', body: undefined })
  expect(api.state.calls[0]!.init.headers).toEqual({})
})

it('sends each change as one command against the revision it just read', async () => {
  await refreshGarden(owner)
  await updateGarden(owner, { type: 'build', id: 'bench' })
  await updateGarden(owner, { type: 'move', id: 'bench', position: { x: 601, y: 597 } })
  await updateGarden(owner, { type: 'remove', id: 'bench' })
  await updateGarden(owner, { type: 'undo' })
  await updateGarden(owner, { type: 'reset' })
  await updateGarden(owner, { type: 'geode' })
  expect(api.commands().map(({ requestId, ...command }) => ({ ...command, requestId: typeof requestId }))).toEqual([
    { requestId: 'string', expectedRevision: 0, action: 'build', itemId: 'bench' },
    // A place is sent as the 12-pixel ground grid has it.
    { requestId: 'string', expectedRevision: 1, action: 'move', itemId: 'bench', position: { x: 600, y: 600 } },
    { requestId: 'string', expectedRevision: 2, action: 'remove', itemId: 'bench' },
    { requestId: 'string', expectedRevision: 3, action: 'undo' },
    { requestId: 'string', expectedRevision: 4, action: 'reset' },
    { requestId: 'string', expectedRevision: 5, action: 'geode' },
  ])
  expect(new Set(api.commands().map(command => command.requestId)).size).toBe(6)
  const sent = api.state.calls.at(-1)!
  expect(sent).toMatchObject({ method: 'POST', url: '/api/garden/commands' })
  expect(sent.init.headers).toEqual({ 'Content-Type': 'application/json' })
  expect(gardenFor(owner)).toMatchObject({ community: { balance: 0, owned: [], unlocks: ['amethyst'] }, remote: { revision: 6 }, error: '' })
})

it('shares concurrent reads instead of queueing one for each', async () => {
  const answer = deferredResponse()
  api.state.onRead = () => answer.promise
  const reads = [refreshGarden(owner), refreshGarden(owner), refreshGarden(owner)]
  await vi.waitFor(() => expect(api.reads()).toHaveLength(1))
  answer.resolve(Response.json(api.state.garden))
  await Promise.all(reads)
  expect(api.reads()).toHaveLength(1)
})

it('reuses a Garden confirmed a moment ago when the screen mounts again', async () => {
  await refreshGarden(owner)
  const hook = renderHook(() => useGarden())
  await act(async () => { await Promise.resolve() })
  expect(hook.result.current.available).toBe(true)
  expect(api.reads()).toHaveLength(1)
})

it('reads again once the confirmed Garden is 30 seconds old, and whenever it is asked to', async () => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  await refreshGarden(owner)
  const recent = renderHook(() => useGarden())
  await act(async () => { await Promise.resolve() })
  recent.unmount()
  expect(api.reads()).toHaveLength(1)
  now += 30_001
  const stale = renderHook(() => useGarden())
  await vi.waitFor(() => expect(api.reads()).toHaveLength(2))
  await vi.waitFor(() => expect(stale.result.current.available).toBe(true))
  stale.unmount()
  await refreshGarden(owner)
  expect(api.reads()).toHaveLength(3)
})

it('does not take a failed read for permission to change the Garden', async () => {
  await refreshGarden(owner)
  api.state.onRead = async () => { throw new TypeError('Failed to fetch') }
  await refreshGarden(owner)
  const hook = renderHook(() => useGarden())
  expect(hook.result.current).toMatchObject({ available: false, state: { error: UNCONFIRMED, community: { balance: 300 } } })
  await act(async () => { expect((await hook.result.current.dispatch({ type: 'build', id: 'bench' })).cancelled).toBe(true) })
  expect(api.commands()).toHaveLength(0)
  api.state.onRead = null
  await act(async () => { await hook.result.current.refresh() })
  expect(hook.result.current).toMatchObject({ available: true, state: { error: '' } })
})

it('gives up on a read that has no answer after 15 seconds', async () => {
  vi.useFakeTimers()
  api.state.onRead = init => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
  const read = refreshGarden(owner)
  await vi.advanceTimersByTimeAsync(14_999)
  expect(gardenFor(owner)).toMatchObject({ pending: true, error: '' })
  await vi.advanceTimersByTimeAsync(1)
  expect(await read).toBeNull()
  expect(gardenFor(owner)).toMatchObject({ pending: false, error: UNCONFIRMED })
})

it('does not share a read that was queued before a change', async () => {
  await refreshGarden(owner)
  const answer = deferredResponse()
  api.state.onRead = () => answer.promise
  const first = refreshGarden(owner)
  await vi.waitFor(() => expect(api.reads()).toHaveLength(2))
  api.state.onRead = null
  const write = updateGarden(owner, { type: 'build', id: 'bench' })
  const after = refreshGarden(owner)
  answer.resolve(Response.json(api.state.garden))
  await first
  await write
  expect((await after)?.owned).toContain('bench')
  expect(api.commands()).toHaveLength(1)
})

it('builds on the Garden as the account has it now, not as the screen last showed it', async () => {
  await refreshGarden(owner)
  api.change({ balance: 985, owned: ['bench'], costs: { bench: 15 } })
  const result = await updateGarden(owner, { type: 'build', id: 'river' })
  expect(result.cancelled).toBe(false)
  expect(result.before.community.owned).toEqual(['bench'])
  expect(result.after.community).toMatchObject({ balance: 905, owned: ['bench', 'river'] })
})

it('neither overspends nor buys twice from a screen that is behind', async () => {
  await refreshGarden(owner)
  api.change({ balance: 5, owned: ['bench'], costs: { bench: 15 } })
  expect((await updateGarden(owner, { type: 'build', id: 'bench' })).cancelled).toBe(true)
  expect((await updateGarden(owner, { type: 'build', id: 'river' })).cancelled).toBe(true)
  expect(api.state.garden).toMatchObject({ balance: 5, owned: ['bench'] })
  // The Garden said no to both, so nothing is in doubt and nothing has to be refreshed by hand.
  expect(gardenFor(owner)).toMatchObject({ community: { balance: 5, owned: ['bench'] }, pending: false, error: '' })
})

it.each(['revision_conflict', 'insufficient_balance', 'item_unavailable', 'nothing_to_undo', 'balance_limit'])('shows the Garden as it is after %s, and does not send the command again', async code => {
  await refreshGarden(owner)
  api.state.onCommand = async () => {
    api.change({ balance: 120 })
    return refusal(409, code, 'The Garden does not allow that.')
  }
  const result = await updateGarden(owner, { type: 'build', id: 'bench' })
  expect(result.cancelled).toBe(true)
  expect(api.commands()).toHaveLength(1)
  expect(gardenFor(owner)).toMatchObject({ community: { balance: 120 }, remote: { revision: 1 }, pending: false, error: '' })
})

it.each([
  ['got no answer', async () => { throw new TypeError('Failed to fetch') }],
  ['failed on the server', async () => refusal(500, 'internal_error', 'Something went wrong. Please try again.')],
  ['was answered with something that is no Garden', async () => Response.json({ balance: 'plenty' })],
])('never sends a change again when it %s, and allows no other before the Garden is read', async (_name, answer) => {
  await refreshGarden(owner)
  api.state.onCommand = answer
  expect((await updateGarden(owner, { type: 'build', id: 'bench' })).cancelled).toBe(true)
  expect(gardenFor(owner)).toMatchObject({ pending: false, error: UNCONFIRMED })
  api.state.onCommand = null
  expect((await updateGarden(owner, { type: 'build', id: 'river' })).cancelled).toBe(true)
  expect(api.commands()).toHaveLength(1)
  await refreshGarden(owner)
  expect(gardenFor(owner).error).toBe('')
  expect((await updateGarden(owner, { type: 'build', id: 'river' })).cancelled).toBe(false)
})

it('says in the API’s words why there is no Garden for this account', async () => {
  const message = 'Your Garden opens once your email is confirmed and your profile shows you are 18 or over.'
  api.state.onRead = async () => refusal(403, 'garden_unavailable', message)
  expect(await refreshGarden(owner)).toBeNull()
  expect(gardenFor(owner)).toMatchObject({ pending: false, error: message })
  expect(gardenFor(owner).remote).toBeUndefined()
})

it('says in the API’s words to wait after too many requests, and changes nothing', async () => {
  await refreshGarden(owner)
  api.state.onCommand = async () => refusal(429, 'rate_limited', 'Too many attempts. Please wait and try again.', { 'Retry-After': '20' })
  expect((await updateGarden(owner, { type: 'build', id: 'bench' })).cancelled).toBe(true)
  expect(gardenFor(owner)).toMatchObject({ community: { balance: 300, owned: [] }, pending: false, error: 'Too many attempts. Please wait and try again.' })
  expect(api.commands()).toHaveLength(1)
})

it('leaves the choice of what a geode holds to the account, and reports what it opened', async () => {
  await refreshGarden(owner)
  api.change({ balance: 700, unlocks: ['amethyst'] })
  const result = await updateGarden(owner, { type: 'geode' })
  expect(result.before.community.unlocks).toEqual(['amethyst'])
  expect(result.after.community).toMatchObject({ balance: 400, unlocks: ['amethyst', 'rose-quartz'] })
  expect(Object.keys(api.commands()[0]!).sort()).toEqual(['action', 'expectedRevision', 'requestId'])
})

it('reads the account when another tab signals a change, whatever the device holds', async () => {
  await refreshGarden(owner)
  localStorage.setItem(accountGardenKey(owner), JSON.stringify({ balance: 999_999, owned: ['hall'], unlocks: [], positions: {}, costs: {} }))
  window.dispatchEvent(new StorageEvent('storage', { key: accountGardenKey(owner), storageArea: localStorage }))
  await vi.waitFor(() => expect(api.reads()).toHaveLength(2))
  await refreshGarden(owner)
  expect(gardenFor(owner).community).toMatchObject({ balance: 300, owned: [] })
  const reads = api.reads().length
  window.dispatchEvent(new StorageEvent('storage', { key: accountGardenKey('other'), storageArea: localStorage }))
  await Promise.resolve()
  expect(api.reads()).toHaveLength(reads)
})

it('keeps a purchase on the account when the device refuses to store anything', async () => {
  await refreshGarden(owner)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Denied') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Denied') })
  const result = await updateGarden(owner, { type: 'build', id: 'bench' })
  expect(result.cancelled).toBe(false)
  expect(result.after.storageAvailable).toBe(false)
  expect(api.state.garden.balance).toBe(285)
})

it('sends nothing from a screen whose account was switched away from, signed out, or switched back to', async () => {
  const hook = renderHook(() => useGarden())
  await act(async () => { await refreshGarden(owner) })
  const stale = hook.result.current.dispatch
  signIn('other')
  hook.rerender()
  await act(async () => { await refreshGarden('other') })
  await act(async () => { expect((await stale({ type: 'build', id: 'bench' })).cancelled).toBe(true) })
  const signedOut = hook.result.current.dispatch
  retainGardenFor(null)
  setSession(null)
  await act(async () => { expect((await signedOut({ type: 'build', id: 'bench' })).cancelled).toBe(true) })
  signIn(owner)
  hook.rerender()
  await act(async () => { expect((await stale({ type: 'build', id: 'bench' })).cancelled).toBe(true) })
  expect(api.commands()).toHaveLength(0)
})

it('offers Undo for this screen’s own changes, keeps it through a reward, and takes the change back on the account', async () => {
  const hook = renderHook(() => useGarden())
  await vi.waitFor(() => expect(hook.result.current.available).toBe(true))
  expect(hook.result.current.state.undoRevision).toBeUndefined()
  await act(async () => { await hook.result.current.dispatch({ type: 'build', id: 'bench' }) })
  expect(hook.result.current.state).toMatchObject({ undoRevision: 1, remote: { revision: 1, canUndo: true } })
  await act(async () => { await hook.result.current.earn('check-in') })
  expect(hook.result.current.state).toMatchObject({ undoRevision: 2, remote: { revision: 2, canUndo: true } })
  await act(async () => { expect((await hook.result.current.dispatch({ type: 'undo' })).cancelled).toBe(false) })
  expect(hook.result.current.state).toMatchObject({ community: { balance: 320, owned: [] }, remote: { revision: 3, canUndo: false } })
  expect(hook.result.current.state.undoRevision).toBeUndefined()
})

it('withdraws Undo once the Garden changed somewhere else, and sends nothing', async () => {
  await refreshGarden(owner)
  await updateGarden(owner, { type: 'build', id: 'bench' })
  api.change({ balance: 205, owned: ['bench', 'river'], costs: { bench: 15, river: 80 } })
  const result = await updateGarden(owner, { type: 'undo' })
  expect(result.cancelled).toBe(true)
  expect(result.after.community).toMatchObject({ balance: 205, owned: ['bench', 'river'] })
  expect(api.commands()).toHaveLength(1)
  expect(gardenFor(owner).undoRevision).toBeUndefined()
  expect(gardenFor(owner).remote?.canUndo).toBe(true)
  // Reading again does not bring Undo back. This screen's next change does.
  await refreshGarden(owner)
  expect(gardenFor(owner).undoRevision).toBeUndefined()
  await updateGarden(owner, { type: 'build', id: 'lanterns' })
  expect(gardenFor(owner)).toMatchObject({ undoRevision: 3, remote: { revision: 3 } })
})

it('sends nothing under another account’s session, even before the screen has caught up with the switch', async () => {
  await refreshGarden(owner)
  setSession({ user: { id: 'other', email: 'other@example.test' }, access_token: 'other' })
  expect((await updateGarden(owner, { type: 'build', id: 'bench' })).cancelled).toBe(true)
  expect(api.state.calls).toHaveLength(1)
  expect(gardenFor(owner).error).toBe(UNCONFIRMED)
})

it('checks whose Garden it is again after waiting for the lock, even after switching away and back', async () => {
  await refreshGarden(owner)
  const lock = heldLock()
  const pending = updateGarden(owner, { type: 'build', id: 'bench' })
  await lock.entered()
  signIn('other')
  signIn(owner)
  lock.release()
  expect((await pending).cancelled).toBe(true)
  expect(api.commands()).toHaveLength(0)
})

it('does not take the first account kept for a screen that is out of date', async () => {
  retainGardenFor('other')
  const hook = renderHook(() => useGarden()), dispatch = hook.result.current.dispatch
  retainGardenFor(owner)
  await act(async () => {
    await refreshGarden(owner)
    expect((await dispatch({ type: 'build', id: 'bench' })).cancelled).toBe(false)
  })
  retainGardenFor('other')
  retainGardenFor(owner)
  await act(async () => { expect((await dispatch({ type: 'build', id: 'river' })).cancelled).toBe(true) })
  expect(api.commands()).toHaveLength(1)
})

for (const failure of ['unsupported', 'reject', 'throw'] as const) it(`relies on the API’s revision when Web Locks ${failure}`, async () => {
  await refreshGarden(owner)
  if (failure === 'unsupported') Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  else vi.spyOn(navigator.locks, 'request').mockImplementation(() => { if (failure === 'throw') throw new Error('Denied'); return Promise.reject(new Error('Denied')) })
  await updateGarden(owner, { type: 'build', id: 'bench' })
  const result = await updateGarden(owner, { type: 'build', id: 'river' })
  expect(result.cancelled).toBe(false)
  expect(result.after.community).toMatchObject({ balance: 205, owned: ['bench', 'river'] })
  expect(api.commands()).toHaveLength(2)
})

it('reads the Garden a change starts from only once the lock is granted', async () => {
  await refreshGarden(owner)
  const lock = heldLock()
  const pending = updateGarden(owner, { type: 'build', id: 'river' })
  await lock.entered()
  api.change({ balance: 285, owned: ['bench'], costs: { bench: 15 } })
  lock.release()
  expect((await pending).after.community).toMatchObject({ balance: 205, owned: ['bench', 'river'] })
  expect(navigator.locks.request).toHaveBeenCalledWith(accountGardenKey(owner), { mode: 'exclusive' }, expect.any(Function))
})

it('cancels what is in flight for an account that was switched away from, and drops its late answer', async () => {
  const answer = deferredResponse()
  let signal: AbortSignal | null | undefined
  api.state.onRead = init => { signal = init.signal; return answer.promise }
  const pending = refreshGarden(owner)
  await vi.waitFor(() => expect(signal).toBeDefined())
  signIn('other')
  expect(signal?.aborted).toBe(true)
  answer.resolve(Response.json(api.state.garden))
  expect(await pending).toBeNull()
  expect(localStorage.getItem(accountGardenKey(owner))).toBeNull()
})

it('moves by the keyboard from where each earlier step left the item', async () => {
  await refreshGarden(owner)
  await Promise.all(Array.from({ length: 5 }, () => updateGarden(owner, { type: 'nudge', id: 'pebble', delta: { x: 12, y: 0 } })))
  expect(api.commands().map(command => command.action === 'move' && command.position.x)).toEqual([732, 744, 756, 768, 780])
  expect(gardenFor(owner).community.positions.pebble).toEqual({ x: 780, y: 612 })
})

it('sends no move for an item that is no longer placed', async () => {
  await refreshGarden(owner)
  await updateGarden(owner, { type: 'build', id: 'bench' })
  api.change({ balance: 300, owned: [], costs: {} })
  expect((await updateGarden(owner, { type: 'move', id: 'bench', position: { x: 600, y: 600 } })).cancelled).toBe(true)
  expect(api.commands()).toHaveLength(1)
  expect(gardenFor(owner)).toMatchObject({ community: { owned: [] }, error: '' })
})

it('collects a reward as a command, and says so only when Pebbles were added', async () => {
  const hook = renderHook(() => useGarden())
  await vi.waitFor(() => expect(hook.result.current.available).toBe(true))
  let collected: unknown
  await act(async () => { collected = await hook.result.current.earn('check-in') })
  expect(collected).toMatchObject({ balance: 320 })
  expect(api.commands()).toEqual([{ requestId: expect.any(String), expectedRevision: 0, action: 'check-in' }])
  expect(hook.result.current.state.remote?.rewards).toMatchObject({ checkedIn: true, checkInDays: ['2026-11-05'] })

  // Collected already, on another device say: the account pays nothing and does not refuse.
  await act(async () => { collected = await hook.result.current.earn('check-in') })
  expect(collected).toBeNull()
  expect(hook.result.current).toMatchObject({ available: true, state: { community: { balance: 320 }, error: '' } })

  // A reward that the account refuses is not there to collect, and nothing is in doubt.
  await act(async () => { collected = await hook.result.current.earn('connection-reward') })
  expect(collected).toBeNull()
  expect(hook.result.current).toMatchObject({ available: true, state: { community: { balance: 320 }, error: '' } })
  expect(api.commands().map(command => command.action)).toEqual(['check-in', 'check-in', 'connection-reward'])
})

it('marks a reward as waiting only while one can be collected', () => {
  const collected = { ...openRewards, checkedIn: true, profileClaimed: true }
  expect(hasGardenReward(undefined)).toBe(false)
  expect(hasGardenReward(collected)).toBe(false)
  expect(hasGardenReward({ ...collected, checkedIn: false })).toBe(true)
  expect(hasGardenReward({ ...collected, profileClaimed: false })).toBe(true)
  expect(hasGardenReward({ ...collected, social: { ...collected.social, connectionAvailable: true } })).toBe(true)
  expect(hasGardenReward({ ...collected, social: { ...collected.social, keepInTouchAvailable: true } })).toBe(true)
})
