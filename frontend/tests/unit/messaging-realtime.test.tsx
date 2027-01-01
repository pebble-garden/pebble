import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Person } from '../../../shared/api'
import type { Message, SendMessage } from '../../../shared/messaging'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { SessionQueryProvider } from '../../src/data/SessionQueryProvider'
import { Messages } from '../../src/features/messaging/Messages'

const me = '00000000-0000-4000-8000-00000000000a', them = '00000000-0000-4000-8000-00000000000b', other = '00000000-0000-4000-8000-00000000000d'
const chat = '00000000-0000-4000-8000-00000000000c', chatPath = `/messages/chat?conversation=${chat}`

const api = vi.hoisted(() => ({ inbox: vi.fn(), activity: vi.fn(), conversation: vi.fn(), messages: vi.fn(), send: vi.fn(), markRead: vi.fn(), typing: vi.fn() }))
const connections = vi.hoisted(() => ({ disconnect: vi.fn() }))
const realtime = vi.hoisted(() => ({ open: vi.fn() }))
const identity = vi.hoisted(() => ({ id: '' }))
vi.mock('../../src/features/messaging/client', () => ({ messaging: api }))
vi.mock('../../src/features/connections/client', () => ({ connections }))
vi.mock('../../src/auth/realtime-socket', () => ({ openRealtimeSocket: realtime.open }))
vi.mock('../../src/features/events/picks', async importOriginal => ({ ...(await importOriginal<object>()), eventPicksRequest: async () => ({ picks: [] }) }))
vi.mock('../../src/auth/current', () => ({ useCurrent: () => ({ session: { user: { id: identity.id } } }) }))
vi.mock('../../src/features/account/Safety', () => ({ SafetyActions: () => null }))
vi.mock('../../src/features/account/PersonPhoto', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/features/account/PersonPhoto')>()
  return { ...original, PersonPhoto: () => null }
})

/** The socket `openRealtimeSocket` hands over once the API has accepted the session. */
class FakeSocket extends EventTarget {
  closed = false
  /** Either side closing it: the app when it leaves, the API when it drops the socket. */
  close() {
    if (this.closed) return
    this.closed = true
    this.dispatchEvent(new Event('close'))
  }
  say(event: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', ...event }) })) }
}
let sockets: FakeSocket[]
const socket = () => sockets.at(-1)!
const unreachable = () => new ApiRequestError('This service is unavailable. Try again.', 0, 'network')

// The conversation as the API holds it.
const message = (seq: number, senderId = them): Message => ({ id: `message-${seq}`, conversationId: chat, senderId, body: `Message ${seq}`, seq, createdAt: '2026-10-31T12:00:00.000Z' })
let stored: Message[], person: Person, lastReadSeq: number, peerLastReadSeq: number, inContact: boolean, pageSize: number
let sentAs: Map<string, Message>
// A read of the newest messages fails, or its answer is held back until the promise settles.
let failHistory: boolean, heldHistory: Promise<void> | undefined
const gone = () => new ApiRequestError('This conversation or connection is unavailable.', 404, 'not_found')
function pageBefore(cursor: string | null) {
  const items = stored.filter(item => cursor === null || item.seq < Number(cursor)).slice(-pageSize).reverse()
  const oldest = items.at(-1)
  return { items, nextCursor: oldest && stored.some(item => item.seq < oldest.seq) ? String(oldest.seq) : null }
}

const newestReads = () => api.messages.mock.calls.filter(([, cursor]) => cursor === null)
const readPositions = () => api.markRead.mock.calls.map(([, seq]) => seq)
const sends = () => api.send.mock.calls.map(([, sent]) => sent as SendMessage)
const composer = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
async function tick(ms = 100) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
/** The API says that something the user can see changed. */
async function incoming() { act(() => { socket().say({ event: 'changed' }) }); await tick() }
function open() {
  return render(<SessionQueryProvider scope={me}><MemoryRouter initialEntries={[chatPath]}><Messages /></MemoryRouter></SessionQueryProvider>)
}
function openNavigable() {
  return render(<SessionQueryProvider scope={me}><MemoryRouter initialEntries={[chatPath]}><Link to="/elsewhere">Other tab</Link><Link to={chatPath}>Open direct</Link><Routes><Route path="/messages/*" element={<Messages />} /><Route path="/elsewhere" element={<p>Other tab content</p>} /></Routes></MemoryRouter></SessionQueryProvider>)
}

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  vi.useFakeTimers()
  vi.clearAllMocks()
  // The wait before a reconnect is spread at random; here it is always the longest it can be.
  vi.spyOn(Math, 'random').mockReturnValue(1)
  identity.id = me
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  focusManager.setFocused(undefined)
  sockets = []
  realtime.open.mockImplementation(async () => { sockets.push(new FakeSocket()); return socket() })
  stored = [message(1)]; person = { id: them, displayName: 'Friend', photoId: null }
  lastReadSeq = 0; peerLastReadSeq = 0; inContact = true; pageSize = 50; sentAs = new Map()
  failHistory = false; heldHistory = undefined
  api.inbox.mockImplementation(async () => ({ items: [], nextCursor: null }))
  api.activity.mockImplementation(async () => ({ unreadConversations: 0, incomingRequests: 0 }))
  api.conversation.mockImplementation(async () => {
    if (!inContact) throw gone()
    return { id: chat, person, mode: 'friends', createdAt: '2026-10-30T12:00:00.000Z', latestMessage: stored.at(-1) ?? null, unreadCount: 0, lastReadSeq, peerLastReadSeq }
  })
  api.messages.mockImplementation(async (_id: string, cursor: string | null) => {
    if (cursor === null && failHistory) throw new Error('Temporarily unavailable')
    if (!inContact) throw gone()
    // What the API held when the request reached it, however late the answer arrives.
    const answer = pageBefore(cursor)
    if (cursor === null) await heldHistory
    return answer
  })
  api.markRead.mockImplementation(async (_id: string, seq: number) => {
    lastReadSeq = Math.max(lastReadSeq, seq)
    return { lastReadSeq }
  })
  api.send.mockImplementation(async (_id: string, { body, requestId }: SendMessage) => {
    const first = sentAs.get(requestId)
    if (first) return first
    const saved = { ...message(stored.length + 1, me), body }
    stored.push(saved); sentAs.set(requestId, saved); lastReadSeq = saved.seq
    return saved
  })
  api.typing.mockResolvedValue(null)
  connections.disconnect.mockImplementation(async () => { inContact = false; return null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers(); vi.restoreAllMocks()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  focusManager.setFocused(undefined)
})

it('shows a message as it arrives, keeps the draft and the focus, and records each read position once', async () => {
  open(); await tick()
  composer().focus(); fireEvent.change(composer(), { target: { value: 'Unsent draft' } })
  expect(readPositions()).toEqual([1])
  const before = newestReads().length
  stored.push(message(2))
  await incoming()
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(composer().value).toBe('Unsent draft')
  expect(document.activeElement).toBe(composer())
  expect(readPositions()).toEqual([1, 2])
  await tick(12000)
  expect(readPositions()).toEqual([1, 2])
  // Recording a read refreshes the inbox, not the history, so it cannot drive a fetch/write loop.
  expect(newestReads()).toHaveLength(before + 1)
})

it('records no read position the API already has', async () => {
  stored = [message(1), message(2, me)]; lastReadSeq = 2
  open(); await tick()
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(readPositions()).toEqual([])
})

it('defers what arrives while hidden, catches up on visibility and focus, and stops after unmount', async () => {
  const view = open(); await tick()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  const count = newestReads().length
  stored.push(message(2))
  await incoming(); await tick(12000)
  expect(newestReads()).toHaveLength(count)
  expect(readPositions()).toEqual([1])
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await tick()
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(readPositions()).toEqual([1, 2])
  const visibleCount = newestReads().length
  act(() => { window.dispatchEvent(new Event('focus')) })
  await tick()
  expect(newestReads().length).toBeGreaterThan(visibleCount)
  const opened = socket()
  view.unmount()
  expect(opened.closed).toBe(true)
  const finalCount = newestReads().length
  act(() => { opened.say({ event: 'changed' }) })
  await tick(120_000)
  act(() => { window.dispatchEvent(new Event('focus')) })
  await tick()
  expect(newestReads()).toHaveLength(finalCount)
  expect(realtime.open).toHaveBeenCalledTimes(1)
})

it('keeps the history and an editable draft through a slow and a failed refresh, without letting a stale one send', async () => {
  open(); await tick()
  composer().focus(); fireEvent.change(composer(), { target: { value: 'Keep this' } })
  let release!: () => void
  heldHistory = new Promise(resolve => { release = resolve })
  await incoming()
  expect(composer().disabled).toBe(false)
  expect(document.activeElement).toBe(composer())
  expect(button('Send').disabled).toBe(true)
  await act(async () => { release() }); await tick()
  heldHistory = undefined; failHistory = true
  await incoming()
  expect(screen.getByText('Message 1')).toBeTruthy()
  expect(composer().value).toBe('Keep this')
  expect(composer().disabled).toBe(false)
  fireEvent.submit(composer().form!)
  await tick()
  expect(sends()).toEqual([])
  expect(readPositions()).toEqual([1])
})

it('shows what the other person has read without recording the same position twice', async () => {
  stored = [message(1, me)]; lastReadSeq = 1
  open(); await tick()
  expect(screen.getByText(/· Sent/)).toBeTruthy()
  stored.push(message(2)); peerLastReadSeq = 1
  await incoming()
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(screen.getByText(/· Read/)).toBeTruthy()
  expect(readPositions()).toEqual([2])
  await tick(8000)
  expect(readPositions()).toEqual([2])
})

it('keeps earlier messages on screen when a new one pushes them off the newest page, and leaves the reader where they are', async () => {
  pageSize = 2; stored = [message(1), message(2), message(3)]
  open(); await tick()
  expect(screen.queryByText('Message 1')).toBeNull()
  fireEvent.click(button('Load earlier messages')); await tick()
  expect(screen.getByText('Message 1')).toBeTruthy()
  expect(api.messages).toHaveBeenLastCalledWith(chat, '2')
  expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull()
  const log = screen.getByRole('log')
  Object.defineProperties(log, { scrollHeight: { configurable: true, value: 2000 }, clientHeight: { configurable: true, value: 500 } })
  log.scrollTop = 100
  fireEvent.scroll(log)
  stored.push(message(4))
  await incoming()
  // The newest page is now messages 3 and 4.
  expect(['Message 1', 'Message 2', 'Message 3', 'Message 4'].map(text => screen.queryByText(text) !== null)).toEqual([true, true, true, true])
  expect(log.scrollTop).toBe(100)
})

it('starts the history over when more arrived than the newest page holds', async () => {
  pageSize = 2; stored = [message(1), message(2)]
  open(); await tick()
  stored.push(message(3), message(4), message(5))
  await incoming()
  // Message 3 was never loaded, so showing 1 and 2 above 4 and 5 would hide a gap.
  expect(['Message 1', 'Message 2', 'Message 3', 'Message 4', 'Message 5'].map(text => screen.queryByText(text) !== null)).toEqual([false, false, false, true, true])
  fireEvent.click(button('Load earlier messages')); await tick()
  expect(['Message 2', 'Message 3'].map(text => screen.queryByText(text) !== null)).toEqual([true, true])
})

it('never sends an unconfirmed message again by itself, and sends the same request when asked to retry', async () => {
  api.send.mockRejectedValueOnce(new Error('Delivery uncertain'))
  open(); await tick()
  fireEvent.change(composer(), { target: { value: 'Message 2' } })
  fireEvent.submit(composer().form!)
  fireEvent.submit(composer().form!)
  await tick()
  expect(sends()).toHaveLength(1)
  await incoming(); await tick(8000)
  expect(sends()).toHaveLength(1)
  fireEvent.click(button('Retry same message')); await tick()
  expect(sends()).toHaveLength(2)
  expect(sends()[1]).toEqual(sends()[0])
  expect(sends()[0]).toEqual({ body: 'Message 2', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  expect(composer().value).toBe('')
  expect(screen.getAllByText('Message 2')).toHaveLength(1)
})

it('records a read position again after a failure, on the next refresh, and then stops', async () => {
  api.markRead.mockRejectedValueOnce(new Error('Read failed'))
  open(); await tick(20)
  expect(screen.getByText(/Read status could not be saved/)).toBeTruthy()
  await incoming()
  expect(readPositions()).toEqual([1, 1])
  expect(screen.queryByText(/Read status could not be saved/)).toBeNull()
  await tick(8000)
  expect(readPositions()).toEqual([1, 1])
})

it('keeps a send whose answer was lost across the inbox and other tabs, and retries it only when asked, as the same request', async () => {
  const original = api.send.getMockImplementation()!
  api.send.mockImplementationOnce(async (...sent) => {
    // The API stored the message; its answer never arrived.
    await original(...sent)
    throw new Error('Lost acknowledgement')
  })
  openNavigable(); await tick()
  fireEvent.change(composer(), { target: { value: 'Repeated text' } })
  fireEvent.click(button('Send')); await tick()
  fireEvent.click(screen.getByRole('link', { name: 'Back to conversations' })); await tick()
  fireEvent.click(screen.getByRole('link', { name: 'Open direct' })); await tick()
  expect(button('Retry same message')).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Other tab' })); await tick()
  failHistory = true
  fireEvent.click(screen.getByRole('link', { name: 'Open direct' })); await tick()
  expect(button('Retry same message').disabled).toBe(true)
  expect(sends()).toHaveLength(1)
  failHistory = false; await incoming()
  expect(sends()).toHaveLength(1)
  fireEvent.click(button('Retry same message')); await tick()
  expect(sends()).toHaveLength(2)
  expect(sends()[1]).toEqual(sends()[0])
  expect(composer().value).toBe('')
  expect(screen.getAllByText('Repeated text')).toHaveLength(1)
  fireEvent.change(composer(), { target: { value: 'Repeated text' } })
  fireEvent.click(button('Send')); await tick()
  expect(sends()[2].requestId).not.toBe(sends()[1].requestId)
  expect(screen.getAllByText('Repeated text')).toHaveLength(2)
})

it('keeps a send that is under way locked after a remount, and clears the draft when it succeeds while another tab is open', async () => {
  const original = api.send.getMockImplementation()!
  let finish!: () => void
  api.send.mockImplementationOnce(async (...sent) => {
    await new Promise<void>(resolve => { finish = resolve })
    return original(...sent)
  })
  openNavigable(); await tick()
  fireEvent.change(composer(), { target: { value: 'Message 2' } })
  fireEvent.click(button('Send')); await tick()
  fireEvent.click(screen.getByRole('link', { name: 'Other tab' })); await tick()
  fireEvent.click(screen.getByRole('link', { name: 'Open direct' })); await tick()
  expect(button('Sending…').disabled).toBe(true)
  fireEvent.submit(composer().form!)
  expect(sends()).toHaveLength(1)
  fireEvent.click(screen.getByRole('link', { name: 'Other tab' })); await tick()
  await act(async () => { finish() }); await tick()
  fireEvent.click(screen.getByRole('link', { name: 'Open direct' })); await tick()
  expect(composer().value).toBe('')
  expect(screen.getByText('Message 2')).toBeTruthy()
})

it('reads everything again when the socket opens, and once for a burst of changes', async () => {
  open(); await tick()
  expect(realtime.open).toHaveBeenCalledTimes(1)
  expect(realtime.open.mock.calls[0][0]).toBeInstanceOf(AbortSignal)
  // Once for the screen, once more because the socket opened after that read began.
  expect(newestReads()).toHaveLength(2)
  stored.push(message(2))
  act(() => { socket().say({ event: 'changed' }); socket().say({ event: 'changed' }); socket().say({ event: 'changed' }) })
  await tick()
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(newestReads()).toHaveLength(3)
})

it('opens a new socket when one closes, quietly, and reads again what it missed', async () => {
  open(); await tick()
  const first = socket()
  stored.push(message(2))
  act(() => { first.close() })
  await tick(999)
  expect(realtime.open).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Message 2')).toBeNull()
  await tick(101)
  expect(realtime.open).toHaveBeenCalledTimes(2)
  expect(socket()).not.toBe(first)
  expect(screen.getByText('Message 2')).toBeTruthy()
  expect(screen.queryByText(/Live updates are unavailable/)).toBeNull()
})

it('says so while the API cannot be reached, waits longer after each failure, and recovers by itself', async () => {
  realtime.open.mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable())
  open(); await tick()
  expect(screen.getByText(/Live updates are unavailable/)).toBeTruthy()
  expect(realtime.open).toHaveBeenCalledTimes(1)
  // 1 s after the first failure, 2 s after the second, 4 s after the third.
  await tick(900); expect(realtime.open).toHaveBeenCalledTimes(2)
  await tick(1900); expect(realtime.open).toHaveBeenCalledTimes(2)
  await tick(100); expect(realtime.open).toHaveBeenCalledTimes(3)
  await tick(3900); expect(realtime.open).toHaveBeenCalledTimes(3)
  expect(screen.getByText(/Live updates are unavailable/)).toBeTruthy()
  stored.push(message(2))
  await tick(200)
  expect(realtime.open).toHaveBeenCalledTimes(4)
  expect(screen.queryByText(/Live updates are unavailable/)).toBeNull()
  expect(screen.getByText('Message 2')).toBeTruthy()
})

it('never waits more than half a minute between attempts', async () => {
  realtime.open.mockRejectedValue(unreachable())
  open(); await tick()
  // 1 + 2 + 4 + 8 + 16 s bring five more attempts; after that each one is 30 s after the last.
  await tick(31_000); expect(realtime.open).toHaveBeenCalledTimes(6)
  await tick(30_000); expect(realtime.open).toHaveBeenCalledTimes(7)
  await tick(30_000); expect(realtime.open).toHaveBeenCalledTimes(8)
})

it('tries again at once when asked to reconnect, and when the window comes back', async () => {
  realtime.open.mockRejectedValue(unreachable())
  open(); await tick(); await tick(1000); await tick(2000)
  expect(realtime.open).toHaveBeenCalledTimes(3)
  act(() => { window.dispatchEvent(new Event('online')) }); await tick(0)
  expect(realtime.open).toHaveBeenCalledTimes(4)
  fireEvent.click(button('Reconnect live updates')); await tick(0)
  expect(realtime.open).toHaveBeenCalledTimes(5)
  realtime.open.mockImplementation(async () => { sockets.push(new FakeSocket()); return socket() })
  fireEvent.click(button('Reconnect live updates')); await tick()
  expect(realtime.open).toHaveBeenCalledTimes(6)
  expect(screen.queryByText(/Live updates are unavailable/)).toBeNull()
  // One socket, and no attempt left over from the waits before it.
  await tick(120_000)
  expect(realtime.open).toHaveBeenCalledTimes(6)
  expect(sockets).toHaveLength(1)
})

it('stops for good once the session has ended', async () => {
  open(); await tick()
  realtime.open.mockRejectedValue(new ApiRequestError('Sign in to continue.', 401, 'unauthenticated'))
  act(() => { socket().close() })
  await tick(120_000)
  expect(realtime.open).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(/Live updates are unavailable/)).toBeNull()
})

it('does not lose a change that arrives while the first read is under way', async () => {
  let release!: () => void
  heldHistory = new Promise(resolve => { release = resolve })
  open(); await tick()
  stored.push(message(2))
  await incoming()
  heldHistory = undefined
  await act(async () => { release() }); await tick()
  expect(screen.getByText('Message 2')).toBeTruthy()
  const count = newestReads().length
  await tick(8000)
  expect(newestReads()).toHaveLength(count)
})

it('closes the socket of an account that left and ignores what still arrives on it', async () => {
  const view = open(); await tick()
  const old = socket()
  identity.id = other
  view.rerender(<SessionQueryProvider scope={other}><MemoryRouter><Messages /></MemoryRouter></SessionQueryProvider>); await tick()
  expect(old.closed).toBe(true)
  expect(realtime.open).toHaveBeenCalledTimes(2)
  const calls = api.inbox.mock.calls.length
  act(() => { old.say({ event: 'changed' }) }); await tick()
  expect(api.inbox.mock.calls).toHaveLength(calls)
  expect(screen.queryByText(/Live updates are unavailable/)).toBeNull()
})

it('shows that the other person is typing until they stop, the flag expires or the socket closes', async () => {
  open(); await tick()
  const typing = (userId: string, value: boolean, conversationId = chat) => act(() => { socket().say({ event: 'typing', data: { conversationId, userId, typing: value } }) })
  const shown = () => screen.queryByRole('status', { name: 'Friend is typing' }) !== null
  typing(them, true); expect(shown()).toBe(true)
  typing(them, false); expect(shown()).toBe(false)
  typing(them, true); await tick(4900); expect(shown()).toBe(true)
  await tick(200); expect(shown()).toBe(false)
  // The user's own flag from another device, another conversation's, and a frame that is no event.
  typing(me, true); typing(them, true, other)
  act(() => { socket().say({ event: 'typing', data: { conversationId: 'chat', userId: them, typing: true } }) })
  expect(shown()).toBe(false)
  typing(them, true); expect(shown()).toBe(true)
  act(() => { socket().close() })
  expect(shown()).toBe(false)
})

it('gives a neutral name to someone whose name the user may not see', async () => {
  person = { id: them, displayName: null, photoId: null }
  open(); await tick()
  expect(screen.getByRole('heading', { name: 'Unavailable account' })).toBeTruthy()
  expect(screen.getByText('Message 1')).toBeTruthy()
})

it('shows a conversation the user cannot open as unavailable: no messages, no read position, no composer', async () => {
  inContact = false
  open(); await tick()
  expect(screen.getByText('This conversation is unavailable.')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Conversation' })).toBeTruthy()
  expect(screen.queryByText('Message 1')).toBeNull()
  expect(screen.queryByText(/No messages yet/)).toBeNull()
  expect(readPositions()).toEqual([])
  expect(composer().disabled).toBe(true)
})

it('takes the messages off the screen when the two fall out of contact, and keeps the draft', async () => {
  open(); await tick()
  fireEvent.change(composer(), { target: { value: 'Keep this' } })
  inContact = false
  await incoming()
  expect(screen.getByText('This conversation is unavailable.')).toBeTruthy()
  expect(screen.queryByText('Message 1')).toBeNull()
  expect(composer().value).toBe('Keep this')
  expect(composer().disabled).toBe(true)
  expect(button('Send').disabled).toBe(true)
})

it('removes the connection when asked and then shows the conversation as unavailable', async () => {
  open(); await tick()
  fireEvent.click(button('Remove connection'))
  expect(screen.getByText(/Remove your connection with Friend\?/)).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove connection' }).at(-1)!); await tick()
  expect(connections.disconnect.mock.calls).toEqual([[them]])
  expect(screen.getByText('This conversation is unavailable.')).toBeTruthy()
  expect(screen.queryByText('Message 1')).toBeNull()
})

it('pages through the inbox with Next and Previous', async () => {
  const row = (id: string, name: string) => ({ id, person: { id, displayName: name, photoId: null }, mode: null, createdAt: '2026-10-30T12:00:00.000Z', latestMessage: null, unreadCount: 0, lastReadSeq: 0, peerLastReadSeq: 0 })
  api.inbox.mockImplementation(async (cursor: string | null) => (cursor === null
    ? { items: [row(them, 'First Friend')], nextCursor: 'after-first' }
    : { items: [row(other, 'Second Friend')], nextCursor: null }))
  render(<SessionQueryProvider scope={me}><MemoryRouter initialEntries={['/messages']}><Messages /></MemoryRouter></SessionQueryProvider>); await tick()
  expect(screen.getByText('First Friend')).toBeTruthy()
  expect(button('Previous').disabled).toBe(true)
  fireEvent.click(button('Next')); await tick()
  expect(api.inbox).toHaveBeenLastCalledWith('after-first', expect.any(AbortSignal))
  expect(screen.getByText('Second Friend')).toBeTruthy()
  expect(screen.queryByText('First Friend')).toBeNull()
  expect(button('Next').disabled).toBe(true)
  fireEvent.click(button('Previous')); await tick()
  expect(screen.getByText('First Friend')).toBeTruthy()
})

it('keeps the draft editable after a definite 4xx rejection', async () => {
  api.send.mockRejectedValueOnce(new ApiRequestError('Rejected', 422, 'invalid_request'))
  open(); await tick()
  fireEvent.change(composer(), { target: { value: 'Too long' } })
  fireEvent.click(button('Send')); await tick()
  expect(composer().disabled).toBe(false)
  expect(screen.queryByRole('button', { name: 'Retry same message' })).toBeNull()
  expect(screen.getByText(/Couldn’t send/)).toBeTruthy()
})

it('leaves an unconfirmed send editable with a plain Retry and a Discard', async () => {
  api.send.mockRejectedValueOnce(unreachable())
  open(); await tick()
  fireEvent.change(composer(), { target: { value: 'Hello' } })
  fireEvent.click(button('Send')); await tick()
  expect(composer().disabled).toBe(false)
  expect(screen.getByText(/Not sent/)).toBeTruthy()
  expect(screen.queryByText(/request ID/i)).toBeNull()
  fireEvent.click(button('Discard'))
  expect(composer().value).toBe('')
  expect(screen.queryByRole('button', { name: 'Retry same message' })).toBeNull()
})
