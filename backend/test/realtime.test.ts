import { once } from 'node:events'
import type { Server } from 'node:http'
import { connect as connectTo, createConnection, createServer, type AddressInfo, type Socket } from 'node:net'
import { serve } from '@hono/node-server'
import { eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createApp } from '../src/app.js'
import { sessions, users } from '../src/auth/schema.js'
import { allowedOrigins } from '../src/http/origins.js'
import { createRealtimeHub, REALTIME_PATH, type RealtimeHub } from '../src/realtime/hub.js'
import { LISTENER_APPLICATION_NAME, type ListenerTimings } from '../src/realtime/listener.js'
import { createFixtures } from './fixtures.js'
import { createHarness, tokenFromMail } from './harness.js'

const h = createHarness()
const f = createFixtures(h)
let hub: RealtimeHub
let url: string
let close: () => Promise<void>

/** A hub of its own behind an HTTP server, as one API instance has it. */
async function serveHub(options: { databaseUrl?: string, listener?: ListenerTimings } = {}) {
  const hub = await createRealtimeHub({
    db: h.db, databaseUrl: options.databaseUrl ?? h.env.DATABASE_URL, auth: h.auth, origins: allowedOrigins(h.env), sweepIntervalMs: 50,
    listener: { retryFirstMs: 20, ...options.listener },
  })
  const app = createApp({ ...h.deps, realtime: hub })
  const server = await new Promise<Server>(resolve => {
    const started = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(started as Server))
  })
  hub.attach(server)
  return {
    hub,
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}${REALTIME_PATH}`,
    async close() {
      await hub.close()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

beforeAll(async () => {
  ({ hub, url, close } = await serveHub())
})
afterAll(() => close())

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
async function connect(token: string, address = url) {
  const connection = await open({}, address)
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
    await hub.publish(h.db, [bo.id], { event: 'typing', data: { conversationId: crypto.randomUUID(), userId: ada.id, typing: true } })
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

const ready = { type: 'ready' }
const changed = { type: 'event', event: 'changed' }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const typingBy = (userId: string) => ({ event: 'typing' as const, data: { conversationId: crypto.randomUUID(), userId, typing: true } })

/** Ends the database session of every listener on this test database, as a restart or a failover does. */
const endListeners = () => h.db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity
  where application_name = ${LISTENER_APPLICATION_NAME} and datname = current_database()`)

/** A TCP relay in front of the database, to take the database away from one hub and nobody else. */
async function relayTo(databaseUrl: string) {
  const target = new URL(databaseUrl)
  const pairs = new Set<[Socket, Socket]>()
  const state = { accepting: true, refused: 0 }
  const server = createServer(client => {
    if (!state.accepting) {
      state.refused += 1
      return client.destroy()
    }
    const upstream = connectTo(Number(target.port), target.hostname)
    const pair: [Socket, Socket] = [client, upstream]
    pairs.add(pair)
    const end = () => {
      client.destroy()
      upstream.destroy()
      pairs.delete(pair)
    }
    client.on('error', end).on('close', end)
    upstream.on('error', end).on('close', end)
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = new URL(databaseUrl)
  url.hostname = '127.0.0.1'
  url.port = String((server.address() as AddressInfo).port)
  const cut = () => {
    for (const [client, upstream] of pairs) {
      client.destroy()
      upstream.destroy()
    }
  }
  return {
    url: url.toString(),
    /** How many connections were turned away while the database was down. */
    get refused() { return state.refused },
    /** Cuts every connection and turns new ones away. */
    down() {
      state.accepting = false
      cut()
    },
    up() { state.accepting = true },
    /** Leaves the open connections open but passes nothing on, like a server that vanished without closing them. */
    stall() {
      for (const [client, upstream] of pairs) {
        client.unpipe(upstream).pause()
        upstream.unpipe(client).pause()
      }
    },
    async close() {
      cut()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

describe('publishing', () => {
  it('reaches every user of a list too long for one notification, once each', async () => {
    const [first, last] = [await h.user(), await h.user()]
    const [a, b] = [await connect(first.token), await connect(last.token)]
    const crowd = Array.from({ length: 1000 }, () => crypto.randomUUID())

    await h.db.transaction(tx => hub.publish(tx, [first.id, ...crowd, last.id, first.id], { event: 'changed' }))
    await waitFor(() => a.frames.length === 2 && b.frames.length === 2)
    await hub.publish(h.db, [...crowd, last.id], typingBy(first.id))
    await waitFor(() => b.frames.length === 3)
    await sleep(50)
    expect(a.frames).toEqual([ready, changed])
    expect(b.frames).toEqual([ready, changed, expect.objectContaining({ event: 'typing' })])
    a.socket.close()
    b.socket.close()
  })

  it('keeps every notification under the size Postgres accepts', async () => {
    const heard: string[] = []
    const listener = new pg.Client({ connectionString: h.env.DATABASE_URL })
    await listener.connect()
    await listener.query('listen pebble_realtime')
    listener.on('notification', message => heard.push(message.payload!))
    const crowd = Array.from({ length: 1000 }, () => crypto.randomUUID())
    try {
      await hub.publish(h.db, crowd, typingBy(crowd[0]!))
      await hub.publish(h.db, [], { event: 'changed' })
      const addressed = () => heard.flatMap(payload => (JSON.parse(payload) as { userIds: string[] }).userIds)
      await waitFor(() => addressed().length >= crowd.length)
      expect(addressed()).toEqual(crowd)
      expect(heard.length).toBeGreaterThan(1)
      for (const payload of heard) {
        expect(Buffer.byteLength(payload)).toBeLessThan(8000)
        expect(JSON.parse(payload)).toMatchObject({ event: 'typing', data: { userId: crowd[0] } })
      }
    } finally {
      await listener.end()
    }
  })

  it('ignores a notification that is not one of its events', async () => {
    const ada = await h.user()
    const a = await connect(ada.token)
    for (const payload of ['not json', '{"userIds":"everyone","event":"changed"}', `{"userIds":["${ada.id}"],"event":"shout"}`, `{"userIds":["${ada.id}"],"event":"typing"}`]) {
      await h.db.execute(sql`select pg_notify('pebble_realtime', ${payload})`)
    }
    await hub.publish(h.db, [ada.id], { event: 'changed' })
    await waitFor(() => a.frames.length === 2)
    await sleep(50)
    expect(a.frames).toEqual([ready, changed])
    a.socket.close()
  })

  it('reaches the sockets of the people a change concerns when the API makes it', async () => {
    const [ada, bo, cy] = [await f.friend(), await f.friend(), await f.friend()]
    const id = await f.connect(ada, bo)
    const [a, b, c] = [await connect(ada.token), await connect(bo.token), await connect(cy.token)]
    await h.request('POST', `/api/conversations/${id}/messages`, { token: ada.token, body: { body: 'hello', requestId: crypto.randomUUID() } })
    await waitFor(() => a.frames.length === 2 && b.frames.length === 2)
    await h.request('POST', `/api/conversations/${id}/typing`, { token: bo.token, body: { typing: true } })
    await waitFor(() => a.frames.length === 3)
    await sleep(50)
    expect(a.frames).toEqual([ready, changed, { type: 'event', event: 'typing', data: { conversationId: id, userId: bo.id, typing: true } }])
    expect(b.frames).toEqual([ready, changed])
    expect(c.frames).toEqual([ready])
    for (const { socket } of [a, b, c]) socket.close()
  })
})

describe('the connection the hub listens on', () => {
  it('is opened again when the database ends it, and every socket is told to read again', async () => {
    const [ada, bo] = [await h.user(), await h.user()]
    const [a, b] = [await connect(ada.token), await connect(bo.token)]
    for (const round of [1, 2]) {
      await endListeners()
      // Nobody heard what was published in between, so everyone is told to read again.
      await waitFor(() => a.frames.length === 2 * round && b.frames.length === 2 * round)
      expect(a.frames.at(-1)).toEqual(changed)
      expect(b.frames.at(-1)).toEqual(changed)
      // The new subscription delivers.
      await hub.publish(h.db, [ada.id, bo.id], typingBy(ada.id))
      await waitFor(() => a.frames.length === 2 * round + 1 && b.frames.length === 2 * round + 1)
      expect(a.frames.at(-1)).toMatchObject({ event: 'typing' })
    }
    a.socket.close()
    b.socket.close()
  })

  it('keeps trying, at growing intervals, while the database is away, and catches up when it is back', async () => {
    const relay = await relayTo(h.env.DATABASE_URL)
    const instance = await serveHub({ databaseUrl: relay.url, listener: { retryFirstMs: 20, retryMaxMs: 80 } })
    try {
      const ada = await h.user()
      const a = await connect(ada.token, instance.url)
      relay.down()
      await waitFor(() => relay.refused >= 3)
      await instance.hub.publish(h.db, [ada.id], typingBy(ada.id))
      const before = relay.refused
      await sleep(400)
      // Waits of 20, 40, 80, 80, … milliseconds: still trying, and not in a tight loop.
      expect(relay.refused - before).toBeGreaterThanOrEqual(2)
      expect(relay.refused - before).toBeLessThanOrEqual(6)
      expect(a.frames).toEqual([ready])

      relay.up()
      await waitFor(() => a.frames.length === 2)
      expect(a.frames[1]).toEqual(changed)
      await instance.hub.publish(h.db, [ada.id], typingBy(ada.id))
      await waitFor(() => a.frames.length === 3)
      expect(a.frames[2]).toMatchObject({ event: 'typing' })
      a.socket.close()
    } finally {
      await instance.close()
      await relay.close()
    }
  })

  it('is replaced when it stops answering without closing', async () => {
    const relay = await relayTo(h.env.DATABASE_URL)
    const instance = await serveHub({ databaseUrl: relay.url, listener: { retryFirstMs: 20, probeIntervalMs: 50, probeTimeoutMs: 1000 } })
    try {
      const ada = await h.user()
      const a = await connect(ada.token, instance.url)
      // Checks that the connection answers find it well and change nothing.
      await sleep(200)
      expect(a.frames).toEqual([ready])

      relay.stall()
      await waitFor(() => a.frames.length === 2, 5000)
      expect(a.frames[1]).toEqual(changed)
      await instance.hub.publish(h.db, [ada.id], typingBy(ada.id))
      await waitFor(() => a.frames.length === 3)
      a.socket.close()
    } finally {
      await instance.close()
      await relay.close()
    }
  })

  it('stops trying once the hub is closed', async () => {
    const relay = await relayTo(h.env.DATABASE_URL)
    const instance = await serveHub({ databaseUrl: relay.url, listener: { retryFirstMs: 20, retryMaxMs: 40 } })
    try {
      relay.down()
      await waitFor(() => relay.refused >= 2)
    } finally {
      await instance.close()
    }
    await sleep(100)
    const attempts = relay.refused
    await sleep(250)
    expect(relay.refused).toBe(attempts)
    await relay.close()
  })

  it('must be there for the hub to start', async () => {
    const relay = await relayTo(h.env.DATABASE_URL)
    relay.down()
    await expect(serveHub({ databaseUrl: relay.url })).rejects.toThrow()
    await relay.close()
  })
})
