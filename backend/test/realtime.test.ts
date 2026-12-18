import { once } from 'node:events'
import type { Server } from 'node:http'
import { createConnection, type AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createApp } from '../src/app.js'
import { sessions, users } from '../src/auth/schema.js'
import { allowedOrigins } from '../src/http/origins.js'
import { createRealtimeHub, REALTIME_PATH, type RealtimeHub } from '../src/realtime/hub.js'
import { createHarness, tokenFromMail } from './harness.js'

const h = createHarness()
let hub: RealtimeHub
let server: Server
let url: string

beforeAll(async () => {
  hub = await createRealtimeHub({ db: h.db, databaseUrl: h.env.DATABASE_URL, auth: h.auth, origins: allowedOrigins(h.env), sweepIntervalMs: 50 })
  const app = createApp({ env: h.env, db: h.db, mailer: h.mailer, realtime: hub, storage: h.storage, auth: h.auth })
  server = await new Promise<Server>(resolve => {
    const started = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(started as Server))
  })
  hub.attach(server)
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${REALTIME_PATH}`
})
afterAll(async () => {
  await hub.close()
  await new Promise(resolve => server.close(resolve))
})

async function waitFor(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** Opens a socket and collects every frame it receives and how it closed. */
async function open(headers: Record<string, string> = {}, address = url) {
  const socket = new WebSocket(address, { headers })
  const frames: Array<Record<string, unknown>> = []
  const closed: { code?: number } = {}
  socket.on('message', raw => frames.push(JSON.parse(String(raw))))
  socket.on('close', code => { closed.code = code })
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject))
  return { socket, frames, closed }
}

/** Opens a socket the way the native app does: no session on the request, the token in a message. */
async function connect(token: string) {
  const connection = await open()
  connection.socket.send(JSON.stringify({ type: 'auth', token }))
  await waitFor(() => connection.frames.length > 0)
  return connection
}

describe('realtime', () => {
  it('delivers events only to the addressed user, after commit', async () => {
    const ada = await h.user()
    const bo = await h.user()
    const a = await connect(ada.token)
    const b = await connect(bo.token)
    expect(a.frames[0]).toEqual({ type: 'ready' })

    await h.db.transaction(async tx => {
      await hub.publish(tx, [ada.id], { event: 'changed' })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(a.frames).toHaveLength(1) // not delivered before commit
    })
    await waitFor(() => a.frames.length === 2)
    expect(a.frames[1]).toEqual({ type: 'event', event: 'changed' })

    await h.db.transaction(async tx => {
      await hub.publish(tx, [ada.id], { event: 'changed' })
      throw new Error('rollback')
    }).catch(() => {})
    await hub.publish(h.db, [bo.id], { event: 'typing', data: { conversationId: 'c1', userId: ada.id, typing: true } })
    await waitFor(() => b.frames.length === 2)
    expect(b.frames[1]).toMatchObject({ event: 'typing', data: { typing: true } })
    expect(a.frames).toHaveLength(2) // rolled-back event never arrived
    a.socket.close()
    b.socket.close()
  })

  it('authenticates a browser by its session cookie, for pages of our own origins only', async () => {
    await h.request('POST', '/api/auth/sign-up/email', { body: { name: '', email: 'ada@example.edu', password: 'correct horse battery' } })
    const confirmed = await h.request('GET', `/api/auth/verify-email?token=${tokenFromMail(h.mailer.last()?.text)}`)
    const Cookie = confirmed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const [ada] = await h.db.select().from(users)

    const { frames, socket } = await open({ Cookie, Origin: 'http://app.test' })
    await waitFor(() => frames.length > 0)
    expect(frames[0]).toEqual({ type: 'ready' })
    expect(hub.connections(ada!.id)).toBe(1)
    socket.close()
    await waitFor(() => hub.connections(ada!.id) === 0)

    await expect(open({ Cookie, Origin: 'https://evil.example' })).rejects.toThrow()
  })

  it('refuses a socket for any other path, even one that is not a URL', async () => {
    const { origin } = new URL(url)
    for (const path of ['/api/realtime/', '/api/health', '//']) {
      await expect(open({}, `${origin}${path}`)).rejects.toThrow()
    }
  })

  it('survives a client that resets the connection while its session is looked up', async () => {
    const ada = await h.user()
    const { hostname, port } = new URL(url)
    const raw = createConnection(Number(port), hostname)
    await once(raw, 'connect')
    const upgrade = [
      `GET ${REALTIME_PATH} HTTP/1.1`, `Host: ${hostname}`, 'Connection: Upgrade', 'Upgrade: websocket',
      'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Authorization: Bearer ${ada.token}`, '', '',
    ].join('\r\n')
    await new Promise(resolve => raw.write(upgrade, resolve))
    raw.resetAndDestroy()

    // Had the reset gone unhandled it would have ended the process; here it would fail the run.
    const { frames, socket } = await open({ Authorization: `Bearer ${ada.token}` })
    await waitFor(() => frames.length > 0)
    expect(frames[0]).toEqual({ type: 'ready' })
    expect(hub.connections(ada.id)).toBe(1)
    socket.close()
  })

  it('authenticates a client that sends its token in the Authorization header', async () => {
    const ada = await h.user()
    const { frames, socket } = await open({ Authorization: `Bearer ${ada.token}` })
    await waitFor(() => frames.length > 0)
    expect(frames[0]).toEqual({ type: 'ready' })
    socket.close()
  })

  it('rejects a token that belongs to no live session', async () => {
    const ada = await h.user()
    const bo = await h.user()
    await h.request('POST', '/api/auth/sign-out', { token: ada.token })
    await h.db.update(users).set({ bannedUntil: new Date(Date.now() + 60_000) }).where(eq(users.id, bo.id))

    for (const token of [ada.token, bo.token, 'nonsense']) {
      const { frames, closed } = await connect(token)
      expect(frames).toEqual([{ type: 'error', code: 'unauthenticated' }])
      await waitFor(() => closed.code === 4001)
    }
    expect(hub.connections(ada.id) + hub.connections(bo.id)).toBe(0)
  })

  it('accepts nothing but one auth message', async () => {
    const ada = await h.user()
    const stranger = await open()
    stranger.socket.send('hello')
    await waitFor(() => stranger.closed.code === 4001)
    expect(stranger.frames).toEqual([{ type: 'error', code: 'bad_message' }])

    const known = await connect(ada.token)
    known.socket.send(JSON.stringify({ type: 'auth', token: ada.token }))
    await waitFor(() => known.closed.code === 4001)
    expect(known.frames).toEqual([{ type: 'ready' }, { type: 'error', code: 'bad_message' }])
    expect(hub.connections(ada.id)).toBe(0)
  })

  it.each<[string, (user: { id: string, token: string }) => PromiseLike<unknown>]>([
    ['signs out', user => h.request('POST', '/api/auth/sign-out', { token: user.token })],
    ['is banned', user => h.db.update(users).set({ bannedUntil: new Date(Date.now() + 60_000) }).where(eq(users.id, user.id))],
    ['lets the session expire', user => h.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, user.id))],
  ])('closes the sockets of a user who %s, and no others', async (_, end) => {
    const ada = await h.user()
    const bo = await h.user()
    const a = await connect(ada.token)
    const b = await connect(bo.token)
    // Sweeps that find the session alive leave the socket open.
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(a.frames).toEqual([{ type: 'ready' }])

    await end(ada)
    await waitFor(() => a.closed.code === 4001)
    expect(a.frames[1]).toEqual({ type: 'error', code: 'unauthenticated' })
    expect(hub.connections(ada.id)).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(b.frames).toEqual([{ type: 'ready' }])
    expect(hub.connections(bo.id)).toBe(1)
    b.socket.close()
  })
})
