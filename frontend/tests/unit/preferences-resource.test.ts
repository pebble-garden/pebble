import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FriendsSearchPreferences, SaveFriendsSearchPreferences } from '../../../shared/friends-search-preferences'
import { useDatingPreferences } from '../../src/features/matchmaking/useDatingPreferences'
import { useFriendsPreferences } from '../../src/features/matchmaking/useFriendsPreferences'
import { emptyDatingProfile, type DatingPreferences } from '../../../shared/dating'
import { setSession } from '../../src/auth/session-store'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))

const area = { id: '00000000-0000-4000-8000-0000000000a1', areaLabel: 'Stony Brook, NY', usable: true }
let stored: FriendsSearchPreferences
let onPut: ((body: SaveFriendsSearchPreferences) => Response | Promise<Response>) | null
const fetchMock = vi.fn(async (_url: string, request: RequestInit) => {
  if (request.method === 'PUT') {
    const body = JSON.parse(String(request.body)) as SaveFriendsSearchPreferences
    if (onPut) return onPut(body)
    if (body.expectedRevision !== stored.revision) return Response.json({ error: { code: 'revision_conflict', message: 'Changed.', details: { revision: stored.revision } } }, { status: 409 })
    stored = { revision: stored.revision + 1, preferences: { ageMin: body.ageMin, ageMax: body.ageMax, radiusMiles: body.radiusMiles, goals: body.goals, searchArea: area } }
  }
  return Response.json(stored)
})
beforeEach(() => {
  setSession({ user: { id: 'first', email: 'first@example.test' }, access_token: 'first' }, false)
  stored = { revision: 0, preferences: null }; onPut = null; fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const draft = (expectedRevision: number): SaveFriendsSearchPreferences => ({ expectedRevision, ageMin: 20, ageMax: 30, radiusMiles: 10, goals: [], searchLocationId: area.id })
const puts = () => fetchMock.mock.calls.filter(([, request]) => request.method === 'PUT')

async function loaded(owner = 'first') {
  const hook = renderHook(({ owner, busy }) => useFriendsPreferences(owner, busy), { initialProps: { owner, busy: false } })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  return hook
}

it('reads the preferences and saves them whole against the revision it read', async () => {
  const hook = await loaded()
  expect(hook.result.current.snapshot).toEqual({ revision: 0, preferences: null })
  await act(async () => { expect(await hook.result.current.save(draft(0))).toMatchObject({ revision: 1 }) })
  expect(hook.result.current.snapshot?.preferences).toMatchObject({ ageMin: 20, searchArea: area })
  expect(JSON.parse(String(puts()[0]![1].body))).toEqual(draft(0))
})

it('sends nothing for a draft made against an older revision, and waits for a reload', async () => {
  const hook = await loaded()
  await act(async () => { expect(await hook.result.current.save(draft(3))).toBeNull() })
  expect(puts()).toHaveLength(0)
  expect(hook.result.current).toMatchObject({ phase: 'conflict', canWrite: false })
  await act(async () => { await hook.result.current.reload() })
  expect(hook.result.current.canWrite).toBe(true)
})

it('locks after the API answers that the preferences changed', async () => {
  const hook = await loaded()
  stored = { ...stored, revision: 2 }
  await act(async () => { expect(await hook.result.current.save(draft(0))).toBeNull() })
  expect(hook.result.current).toMatchObject({ phase: 'conflict', canWrite: false })
  await act(async () => { await hook.result.current.save(draft(0)) })
  expect(puts()).toHaveLength(1)
})

it('keeps a draft the API refused for its content writable, with the API’s reason', async () => {
  const hook = await loaded()
  onPut = () => Response.json({ error: { code: 'search_area_unavailable', message: 'Your search area expired or changed.' } }, { status: 400 })
  await act(async () => { expect(await hook.result.current.save(draft(0))).toBeNull() })
  expect(hook.result.current).toMatchObject({ phase: 'ready', canWrite: true, error: 'Your search area expired or changed.' })
})

it('treats a save without an answer as uncertain until the preferences are read again', async () => {
  const hook = await loaded()
  onPut = () => { throw new TypeError('offline') }
  await act(async () => { expect(await hook.result.current.save(draft(0))).toBeNull() })
  expect(hook.result.current).toMatchObject({ phase: 'uncertain', canWrite: false })
  expect(hook.result.current.error).toContain('may already be saved')
})

it('sends nothing from a save kept from before the account became busy, or after the screen closed', async () => {
  const hook = await loaded()
  const kept = hook.result.current.save
  hook.rerender({ owner: 'first', busy: true })
  await act(async () => { expect(await kept(draft(0))).toBeNull() })
  hook.unmount()
  await act(async () => { expect(await kept(draft(0))).toBeNull() })
  expect(puts()).toHaveLength(0)
})

it('never shows one owner’s preferences to the next', async () => {
  let answer!: (response: Response) => void
  fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { answer = resolve }))
  const hook = renderHook(({ owner }) => useFriendsPreferences(owner), { initialProps: { owner: 'first' } })
  hook.rerender({ owner: 'second' })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  await act(async () => answer(Response.json({ revision: 7, preferences: null })))
  expect(hook.result.current).toMatchObject({ owner: 'second', snapshot: { revision: 0 } })
})

it('leaves Dating preferences read-only while Dating is on', async () => {
  const dating: DatingPreferences = { revision: 2, enabled: true, profile: emptyDatingProfile(), search: null }
  fetchMock.mockImplementation(async () => Response.json(dating))
  const hook = renderHook(() => useDatingPreferences('first'))
  await waitFor(() => expect(hook.result.current.phase).toBe('ready'))
  expect(hook.result.current.canWrite).toBe(false)
})
