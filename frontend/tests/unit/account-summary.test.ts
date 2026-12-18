import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { useAccountSummary } from '../../src/auth/useAccountSummary'
import { editableProfile } from '../../src/features/account/account-client'
import { accountFixture, profileFixture } from './complete-profile-fixture'

const mocks = vi.hoisted(() => ({ read: vi.fn(), onboard: vi.fn(), save: vi.fn() }))
vi.mock('../../src/features/account/account-client', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/features/account/account-client')>(),
  readAccount: mocks.read, onboard: mocks.onboard, saveProfile: mocks.save,
}))

beforeEach(() => {
  mocks.read.mockReset().mockResolvedValue(accountFixture())
  mocks.onboard.mockReset()
  mocks.save.mockReset()
})
afterEach(cleanup)

async function load() {
  const hook = renderHook(() => useAccountSummary('owner'))
  await waitFor(() => expect(hook.result.current.available).toBe(true))
  return hook
}
const changed = { ...editableProfile(profileFixture), displayName: 'Changed' }

it('takes the saved profile from the answer', async () => {
  mocks.save.mockResolvedValue({ ...profileFixture, displayName: 'Changed' })
  const hook = await load()
  await act(async () => { expect(await hook.result.current.saveProfile(changed)).toBe(true) })
  expect(mocks.save).toHaveBeenCalledWith('owner', changed)
  expect(hook.result.current.account).toEqual({ onboarded: true, profile: { ...profileFixture, displayName: 'Changed' } })
})

it('shows a refusal and stays writable, since nothing was stored', async () => {
  mocks.save.mockRejectedValue(new ApiRequestError('That username is taken.', 409, 'username_taken'))
  const hook = await load()
  await act(async () => { expect(await hook.result.current.saveProfile(changed)).toBe(false) })
  expect(hook.result.current.error).toBe('That username is taken.')
  expect(hook.result.current.available).toBe(true)
  expect(hook.result.current.account).toEqual(accountFixture())
})

it('blocks the next write after an unconfirmed one until the account is read again', async () => {
  mocks.save.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const hook = await load()
  await act(async () => { expect(await hook.result.current.saveProfile(changed)).toBe(false) })
  expect(hook.result.current.error).toContain('could not be confirmed')
  expect(hook.result.current.available).toBe(false)
  await act(async () => { expect(await hook.result.current.saveProfile(changed)).toBe(false) })
  expect(mocks.save).toHaveBeenCalledOnce()
  act(() => hook.result.current.reload())
  await waitFor(() => expect(hook.result.current.available).toBe(true))
  expect(mocks.read).toHaveBeenCalledTimes(2)
})

it('does not open the app when the account cannot be read', async () => {
  mocks.read.mockRejectedValue(new TypeError('Failed to fetch'))
  const hook = renderHook(() => useAccountSummary('owner'))
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  expect(hook.result.current.available).toBe(false)
  expect(hook.result.current.error).toBe('Your saved account could not be read. Retry before continuing.')
})
