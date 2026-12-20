import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProfileDetails, SaveProfileDetails } from '../../../shared/profile-details'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { useProfileDetails } from '../../src/features/account/profile-client'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../../src/auth/authorizedRequest', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/auth/authorizedRequest')>(),
  authorizedRequest: mocks.request,
}))
vi.mock('../../src/auth/useSession', () => ({ useSession: () => ({ session: { user: { id: 'owner' } } }) }))

const facts = { education: 'School', occupation: '', languages: [], visibility: { education: true, occupation: false, languages: false } }
let stored: ProfileDetails
const draft = (revision: number): SaveProfileDetails => ({ expectedRevision: revision, facts: { ...facts, occupation: 'Barista' } })
const puts = () => mocks.request.mock.calls.filter(call => call[2]?.method === 'PUT')
const gets = () => mocks.request.mock.calls.filter(call => !call[2]?.method)

beforeEach(() => {
  stored = { revision: 4, facts }
  mocks.request.mockReset()
  mocks.request.mockImplementation(async (_url: string, _schema: unknown, init?: { method?: string; body?: SaveProfileDetails }) => {
    if (init?.method !== 'PUT') return stored
    if (init.body!.expectedRevision !== stored.revision) throw new ApiRequestError('The details changed.', 409, 'revision_conflict')
    stored = { revision: stored.revision + 1, facts: init.body!.facts }
    return stored
  })
})
afterEach(cleanup)

async function load() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => useProfileDetails(), { wrapper })
  await waitFor(() => expect(hook.result.current.canWrite).toBe(true))
  return hook
}

it('saves against the revision read and keeps the saved answer', async () => {
  const hook = await load()
  let saved = false
  await act(async () => { saved = await hook.result.current.save(draft(4)) })
  expect(saved).toBe(true)
  expect(puts()[0]![2]).toMatchObject({ method: 'PUT', body: draft(4) })
  await waitFor(() => expect(hook.result.current.details).toEqual({ revision: 5, facts: draft(4).facts }))
  expect(hook.result.current.canWrite).toBe(true)
})

it.each([
  ['a conflict', () => { stored = { revision: 9, facts } }, 'Saved details changed.'],
  ['an unconfirmed outcome', () => { mocks.request.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch') }) }, 'could not be confirmed'],
])('blocks writes after %s until a reload reads the details again', async (_kind, arrange, message) => {
  const hook = await load()
  arrange()
  await act(async () => { await hook.result.current.save(draft(4)) })
  expect(hook.result.current.error).toContain(message)
  expect(hook.result.current.canWrite).toBe(false)
  const attempts = puts().length
  await act(async () => { expect(await hook.result.current.save(draft(4))).toBe(false) })
  expect(puts()).toHaveLength(attempts)
  await act(async () => { await hook.result.current.reload() })
  expect(gets().length).toBeGreaterThan(1)
  expect(hook.result.current.canWrite).toBe(true)
  expect(hook.result.current.error).toBe('')
})

it('shows a refusal and keeps the draft writable', async () => {
  const hook = await load()
  mocks.request.mockImplementationOnce(async () => { throw new ApiRequestError('Enter a language.', 400, 'invalid_request') })
  await act(async () => { expect(await hook.result.current.save(draft(4))).toBe(false) })
  expect(hook.result.current.error).toBe('Enter a language.')
  expect(hook.result.current.canWrite).toBe(true)
})
