import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSession } from '../../src/auth/session-store'
import { useSettings } from '../../src/features/account/useSettings'
import { deferredResponse, refusal } from './api-responses'
import { defaultSettings, settingsApi } from './settings-fixture'

const UNREAD = 'Detailed preferences are unavailable. Last confirmed values, if any, are kept. Reload saved preferences before saving.'
const CHANGED = 'Saved preferences changed. Reload saved preferences to replace this draft before saving.'
const UNCONFIRMED = 'Detailed preferences save could not be confirmed. Reload saved preferences to reconcile before saving again.'

const signIn = (id: string) => setSession({ user: { id, email: `${id}@example.test` }, access_token: id })
let api: ReturnType<typeof settingsApi>
beforeEach(() => { api = settingsApi(); signIn('first') })
afterEach(() => { cleanup(); setSession(null); vi.unstubAllGlobals() })

async function load() {
  const hook = renderHook(({ id }) => useSettings(id), { initialProps: { id: 'first' } })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  return hook
}
const reload = async (hook: Awaited<ReturnType<typeof load>>) => {
  act(() => hook.result.current.reload())
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
}

it('reads the signed-in user’s settings on the session alone', async () => {
  api.state.stored = { revision: 4, settings: { ...defaultSettings, messages: true } }
  const hook = renderHook(() => useSettings('first'))
  expect(hook.result.current).toMatchObject({ settings: null, loading: true, canWrite: false, error: '' })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, messages: true }, loading: false, error: '' })
  expect(api.state.calls).toHaveLength(1)
  expect(api.state.calls[0]!.init).toMatchObject({ method: 'GET', credentials: 'same-origin', headers: {} })
})

it('saves every switch with one changed, against the revision it last saw', async () => {
  const hook = await load()
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(true) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, messages: true }, canWrite: true, error: '' })
  await act(async () => { expect(await hook.result.current.save({ location: true })).toBe(true) })
  expect(api.puts().map(call => call.body)).toEqual([
    { expectedRevision: 0, settings: { ...defaultSettings, messages: true } },
    { expectedRevision: 1, settings: { ...defaultSettings, messages: true, location: true } },
  ])
  expect(api.puts()[0]!.init).toMatchObject({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } })
  // What a save answers is what is stored: nothing is read again.
  expect(api.gets()).toHaveLength(1)
})

it('shows a change while it is being saved and takes no other change meanwhile', async () => {
  const hook = await load(), answer = deferredResponse()
  api.state.onWrite = () => answer.promise
  let saving!: Promise<boolean>
  act(() => { saving = hook.result.current.save({ matches: true }) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, matches: true }, canWrite: false })
  expect(await hook.result.current.save({ messages: true })).toBe(false)
  act(() => hook.result.current.reload())
  await act(async () => {
    answer.resolve(Response.json({ revision: 1, settings: { ...defaultSettings, matches: true } }))
    expect(await saving).toBe(true)
  })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, matches: true }, canWrite: true })
  expect(api.state.calls.map(call => call.method)).toEqual(['GET', 'PUT'])
})

it('keeps the choice on screen and asks for a reload when the settings changed elsewhere', async () => {
  const hook = await load()
  api.state.stored = { revision: 3, settings: { ...defaultSettings, discoverable: false } }
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(false) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, messages: true }, canWrite: false, error: CHANGED })
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(false) })
  expect(api.puts()).toHaveLength(1)

  await reload(hook)
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, discoverable: false }, canWrite: true, error: '' })
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(true) })
  expect(api.puts()[1]!.body).toEqual({ expectedRevision: 3, settings: { ...defaultSettings, discoverable: false, messages: true } })
})

it.each([
  ['got no answer', async () => { throw new TypeError('Disconnected') }],
  ['failed on the server', async () => refusal(500, 'internal_error', 'Something went wrong. Please try again.')],
  ['was answered with other settings', async () => Response.json({ revision: 1, settings: defaultSettings })],
  ['was answered with another revision', async () => Response.json({ revision: 2, settings: { ...defaultSettings, messages: true } })],
  ['was answered with something that is not settings', async () => Response.json({ saved: true })],
] as const)('neither trusts nor repeats a save that %s', async (_name, answer) => {
  const hook = await load()
  api.state.onWrite = answer
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(false) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, messages: true }, canWrite: false, error: UNCONFIRMED })
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(false) })
  expect(api.puts()).toHaveLength(1)

  api.state.onWrite = null
  await reload(hook)
  expect(hook.result.current).toMatchObject({ settings: defaultSettings, canWrite: true, error: '' })
})

it('puts the switch back when changes come too fast, and takes the next one', async () => {
  const hook = await load()
  api.state.onWrite = async () => refusal(429, 'rate_limited', 'Too many attempts. Please wait and try again.', { 'Retry-After': '20' })
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(false) })
  expect(hook.result.current).toMatchObject({ settings: defaultSettings, canWrite: true, error: 'Too many attempts. Please wait and try again.' })
  api.state.onWrite = null
  await act(async () => { expect(await hook.result.current.save({ messages: true })).toBe(true) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, messages: true }, error: '' })
})

it('says so when the settings cannot be read, and reads them again on reload', async () => {
  api.state.onRead = async () => refusal(500, 'internal_error', 'Something went wrong. Please try again.')
  const hook = renderHook(({ id }) => useSettings(id), { initialProps: { id: 'first' } })
  await waitFor(() => expect(hook.result.current.error).toBe(UNREAD))
  expect(hook.result.current).toMatchObject({ settings: null, loading: false, canWrite: false })
  expect(await hook.result.current.save({ messages: true })).toBe(false)

  api.state.onRead = null
  await reload(hook)
  expect(hook.result.current).toMatchObject({ settings: defaultSettings, canWrite: true, error: '' })
  expect(api.state.calls.map(call => call.method)).toEqual(['GET', 'GET'])
})

it('keeps the last confirmed settings on screen when a reload fails', async () => {
  const hook = await load()
  api.state.onRead = async () => { throw new TypeError('Disconnected') }
  await reload(hook)
  expect(hook.result.current).toMatchObject({ settings: defaultSettings, canWrite: false, error: UNREAD })
})

it('drops a late answer for the user who was signed in before', async () => {
  const late = deferredResponse()
  api.state.onRead = () => late.promise
  const hook = renderHook(({ id }) => useSettings(id), { initialProps: { id: 'first' } })
  await waitFor(() => expect(api.gets()).toHaveLength(1))
  api.state.onRead = null
  api.state.stored = { revision: 2, settings: { ...defaultSettings, datingDiscovery: false } }

  signIn('second')
  hook.rerender({ id: 'second' })
  expect(hook.result.current).toMatchObject({ settings: null, loading: true, canWrite: false })
  expect(api.gets()[0]!.init.signal?.aborted).toBe(true)
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  await act(async () => { late.resolve(Response.json({ revision: 9, settings: { ...defaultSettings, messages: true } })) })
  expect(hook.result.current).toMatchObject({ settings: { ...defaultSettings, datingDiscovery: false }, error: '' })
})

it('sends nothing for a user who is no longer the one signed in', async () => {
  const hook = await load(), kept = hook.result.current.save
  signIn('second')
  // The screen has not drawn for the new user yet.
  await act(async () => { expect(await kept({ messages: true })).toBe(false) })
  hook.rerender({ id: 'second' })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  expect(hook.result.current).toMatchObject({ settings: defaultSettings, error: '' })
  expect(await kept({ messages: true })).toBe(false)
  expect(api.puts()).toHaveLength(0)
})

it('lets a save finish after the screen is left, and drops its answer', async () => {
  const hook = await load(), answer = deferredResponse()
  api.state.onWrite = () => answer.promise
  let saving!: Promise<boolean>
  act(() => { saving = hook.result.current.save({ messages: true }) })
  hook.unmount()
  expect(api.puts()[0]!.init.signal).toBeUndefined()
  answer.resolve(Response.json({ revision: 1, settings: { ...defaultSettings, messages: true } }))
  expect(await saving).toBe(false)
})

it('stops reading when the screen is left', async () => {
  api.state.onRead = () => new Promise<Response>(() => undefined)
  const hook = renderHook(() => useSettings('first'))
  await waitFor(() => expect(api.gets()).toHaveLength(1))
  hook.unmount()
  expect(api.gets()[0]!.init.signal?.aborted).toBe(true)
})
