import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useConversationTyping } from '../../src/features/messaging/useConversationTyping'
// Called as typing(conversationId, typing, { expectedUserId, signal }).
const api = vi.hoisted(() => ({ typing: vi.fn() }))
vi.mock('../../src/features/messaging/client', () => ({ messaging: api }))
beforeEach(() => {
  vi.useFakeTimers()
  api.typing.mockReset().mockResolvedValue(null)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

it('throttles activity without sending draft content and stops when editing becomes idle', async () => {
  const view = renderHook(() => useConversationTyping('chat', true, 'me'))
  act(() => { view.result.current(true); view.result.current(true) }); await flush()
  expect(api.typing).toHaveBeenCalledTimes(1)
  expect(api.typing.mock.calls[0]).toEqual(['chat', true, { expectedUserId: 'me', signal: expect.any(AbortSignal) }])
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  act(() => view.result.current(true)); await flush()
  expect(api.typing).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
  expect(api.typing.mock.calls.at(-1)?.[1]).toBe(false)
  view.unmount()
})

it('stops on blur, permission loss, hiding and unmount; it never starts without permission', async () => {
  const view = renderHook(({ enabled }) => useConversationTyping('chat', enabled, 'me'), { initialProps: { enabled: true } })
  act(() => view.result.current(true)); await flush()
  act(() => window.dispatchEvent(new Event('blur'))); await flush()
  expect(api.typing.mock.calls.at(-1)?.[1]).toBe(false)
  act(() => view.result.current(true)); await flush()
  view.rerender({ enabled: false }); await flush()
  const count = api.typing.mock.calls.length
  act(() => view.result.current(true)); await flush()
  expect(api.typing).toHaveBeenCalledTimes(count)
  view.rerender({ enabled: true })
  act(() => view.result.current(true)); await flush()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  act(() => document.dispatchEvent(new Event('visibilitychange'))); await flush()
  expect(api.typing.mock.calls.at(-1)?.[1]).toBe(false)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  act(() => view.result.current(true)); await flush()
  view.unmount(); await flush()
  expect(api.typing.mock.calls.at(-1)?.[1]).toBe(false)
})

it('keeps a slow start ahead of its stop and treats unavailable typing as best effort', async () => {
  let complete!: () => void
  api.typing.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve }))
  const view = renderHook(() => useConversationTyping('chat', true, 'me'))
  act(() => view.result.current(true)); await flush()
  act(() => view.result.current(false)); await flush()
  expect(api.typing).toHaveBeenCalledTimes(1)
  complete(); await flush()
  expect(api.typing.mock.calls.map(call => call[1])).toEqual([true, false])
  api.typing.mockRejectedValueOnce(new Error('Unavailable'))
  act(() => view.result.current(true)); await flush()
  act(() => view.result.current(false)); await flush()
  expect(api.typing.mock.calls.at(-1)?.[1]).toBe(false)
  view.unmount()
})
