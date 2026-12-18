import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openRealtimeSocket } from '../../src/auth/realtime-socket'
import { endSession, rememberSessionToken, sessionState, sessionToken, setSession, type Session } from '../../src/auth/session-store'

const platform = vi.hoisted(() => ({ native: false, base: '' }))
vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => `${platform.base}${path}`, isNative: () => platform.native }))

class FakeSocket extends EventTarget {
  static opened: FakeSocket[] = []
  sent: string[] = []
  closed = false
  constructor(readonly url: URL) { super(); FakeSocket.opened.push(this) }
  send(data: string) { this.sent.push(data) }
  close() { this.closed = true; this.end(1000) }
  open() { this.dispatchEvent(new Event('open')) }
  say(message: unknown) { this.dispatchEvent(new MessageEvent('message', { data: typeof message === 'string' ? message : JSON.stringify(message) })) }
  end(code: number) { this.dispatchEvent(new CloseEvent('close', { code })) }
}
const socket = () => FakeSocket.opened.at(-1)!
const account = (id: string): Session => ({ user: { id, email: `${id}@example.test` }, access_token: id })

beforeEach(() => {
  platform.native = false
  platform.base = ''
  FakeSocket.opened = []
  localStorage.clear()
  setSession(account('account-a'))
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => { endSession(); vi.unstubAllGlobals() })

it('opens the socket beside the page and leaves authentication to the cookie in a browser', async () => {
  const opening = openRealtimeSocket()
  expect(String(socket().url)).toBe(`${window.location.origin.replace(/^http/, 'ws')}/api/realtime`)
  socket().open()
  expect(socket().sent).toEqual([])
  socket().say({ type: 'ready' })
  await expect(opening).resolves.toBe(socket())
})

it('sends the stored token once as the first message in the native app', async () => {
  platform.native = true
  platform.base = 'https://api.fixture.invalid'
  rememberSessionToken('native-token.signature')
  const opening = openRealtimeSocket()
  expect(String(socket().url)).toBe('wss://api.fixture.invalid/api/realtime')
  expect(socket().sent).toEqual([])
  socket().open()
  expect(socket().sent).toEqual([JSON.stringify({ type: 'auth', token: 'native-token.signature' })])
  socket().say({ type: 'ready' })
  await expect(opening).resolves.toBe(socket())
})

it('hands the socket over at ready and leaves its events and its closing to the caller', async () => {
  const opening = openRealtimeSocket()
  socket().open()
  socket().say('not json')
  socket().say({ type: 'event', event: 'changed' })
  socket().say({ type: 'ready' })
  const ready = await opening
  expect(ready).toBe(socket())
  socket().say({ type: 'event', event: 'typing', data: {} })
  socket().say({ type: 'ready' })
  socket().end(1006)
  expect(sessionState().session).toEqual(account('account-a'))
  expect(socket().closed).toBe(false)
})

it('signs the app out when the API closes a ready socket because its session has ended', async () => {
  const opening = openRealtimeSocket()
  socket().open()
  socket().say({ type: 'ready' })
  await opening
  socket().say({ type: 'error', code: 'unauthenticated' })
  expect(sessionState().session).toEqual(account('account-a'))
  socket().end(4001)
  expect(sessionState().session).toBeNull()
})

it('opens nothing when nobody is signed in, or the native app holds no token', async () => {
  platform.native = true
  await expect(openRealtimeSocket()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' })
  platform.native = false
  setSession(null)
  await expect(openRealtimeSocket()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' })
  expect(FakeSocket.opened).toEqual([])
})

it('signs the app out when the API refuses the session', async () => {
  platform.native = true
  rememberSessionToken('native-token.signature')
  const opening = openRealtimeSocket()
  socket().open()
  socket().say({ type: 'error', code: 'unauthenticated' })
  socket().end(4001)
  await expect(opening).rejects.toMatchObject({ status: 401, code: 'unauthenticated' })
  expect(sessionState().session).toBeNull()
  expect(sessionToken()).toBeNull()
})

it('keeps a newer sign-in when the refusal is for the session before it', async () => {
  const opening = openRealtimeSocket()
  socket().open()
  setSession(account('account-b'))
  socket().say({ type: 'error', code: 'unauthenticated' })
  socket().end(4001)
  await expect(opening).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(sessionState().session).toEqual(account('account-b'))
})

it.each([
  ['a socket that never connects', null, 'network'],
  ['an authentication that came too late', 'auth_timeout', 'auth_timeout'],
  ['a message the API could not read', 'bad_message', 'bad_message'],
])('rejects for %s and leaves the session alone', async (_case, refusal, code) => {
  const opening = openRealtimeSocket()
  if (refusal) { socket().open(); socket().say({ type: 'error', code: refusal }) }
  socket().end(refusal ? 4001 : 1006)
  await expect(opening).rejects.toMatchObject({ status: 0, code, message: 'This service is unavailable. Try again.' })
  expect(sessionState().session).toEqual(account('account-a'))
})

it('closes the socket and rejects with the reason when the caller gives up before ready', async () => {
  const waiting = new AbortController()
  const opening = openRealtimeSocket(waiting.signal)
  socket().open()
  waiting.abort(new Error('The screen closed.'))
  await expect(opening).rejects.toThrow('The screen closed.')
  expect(socket().closed).toBe(true)
  expect(sessionState().session).toEqual(account('account-a'))

  const given = new AbortController()
  given.abort()
  await expect(openRealtimeSocket(given.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(FakeSocket.opened).toHaveLength(1)
})

it('no longer listens to the caller once the socket is theirs', async () => {
  const waiting = new AbortController()
  const opening = openRealtimeSocket(waiting.signal)
  socket().open()
  socket().say({ type: 'ready' })
  await opening
  waiting.abort()
  expect(socket().closed).toBe(false)
})
