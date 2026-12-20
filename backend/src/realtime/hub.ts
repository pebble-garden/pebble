import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { fromNodeHeaders } from 'better-auth/node'
import { sql } from 'drizzle-orm'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import { RealtimeEventSchema, type RealtimeEvent } from '../../../shared/realtime.js'
import type { Auth } from '../auth/auth.js'
import { readSession } from '../auth/session.js'
import { liveSessionIds } from '../auth/store.js'
import type { Db, Queryable } from '../db/index.js'
import { listen, type ListenerTimings } from './listener.js'

export const REALTIME_PATH = '/api/realtime'
const CHANNEL = 'pebble_realtime'
const AUTH_TIMEOUT_MS = 10_000
const SWEEP_INTERVAL_MS = 30_000
// Postgres refuses a NOTIFY payload of 8000 bytes or more.
const MAX_PAYLOAD_BYTES = 7999

/**
 * A socket is authenticated by the session its opening request carries: the session cookie in a
 * browser, a bearer token in the Authorization header elsewhere. A client that can send neither
 * (a page on another origin, such as the Android app's) sends its bearer token in a message.
 *
 * Server → client messages:
 *   { type: 'ready' }                                   the socket is authenticated
 *   { type: 'event', event: 'changed' }                 something the user can see changed; refetch
 *   { type: 'event', event: 'typing', data: {...} }     typing indicator
 *   { type: 'error', code }                             then the socket closes with code 4001
 * Client → server: { type: 'auth', token } — once, within 10 s, and only if `ready` did not arrive.
 *
 * The events are `RealtimeEventSchema` in `shared/realtime.ts`. They are best effort: one that is
 * published while a socket is away, or while this instance is not listening, is not sent later.
 * A client therefore reads again whenever its socket opens, and this hub sends `changed` to every
 * socket when it has been unable to listen for a while.
 */
export type { RealtimeEvent }

export interface Realtime {
  /**
   * Queues an event for the given users. When `db` is a transaction the event is delivered only
   * if it commits (Postgres NOTIFY semantics).
   */
  publish(db: Queryable, userIds: string[], event: RealtimeEvent): Promise<void>
}

// The token goes into a header, so it is limited to characters a header value may hold.
const ClientMessage = z.object({ type: z.literal('auth'), token: z.string().regex(/^[\x21-\x7e]{1,4096}$/) }).strict()

const Notification = z.object({ userIds: z.array(z.string()) }).and(RealtimeEventSchema)

/** The NOTIFY payloads that carry an event to the given users: as few as the size limit allows. */
function payloadsFor(userIds: string[], event: RealtimeEvent) {
  const payloads: string[] = []
  const empty = Buffer.byteLength(JSON.stringify({ userIds: [], ...event }))
  let batch: string[] = []
  let size = empty
  for (const userId of new Set(userIds)) {
    // The id in quotes, and the comma before it.
    const cost = Buffer.byteLength(JSON.stringify(userId)) + 1
    if (batch.length > 0 && size + cost > MAX_PAYLOAD_BYTES) {
      payloads.push(JSON.stringify({ userIds: batch, ...event }))
      batch = []
      size = empty
    }
    batch.push(userId)
    size += cost
  }
  if (batch.length > 0) payloads.push(JSON.stringify({ userIds: batch, ...event }))
  return payloads
}

/** Publishes without listening; used by tests and processes that never hold sockets. */
export const notifyOnly: Realtime = {
  async publish(db, userIds, event) {
    for (const payload of payloadsFor(userIds, event)) await db.execute(sql`select pg_notify(${CHANNEL}, ${payload})`)
  },
}

interface Client {
  socket: WebSocket
  userId: string
  sessionId: string
  alive: boolean
}

export interface RealtimeHub extends Realtime {
  attach(server: Server): void
  close(): Promise<void>
  /** Sockets currently authenticated for a user (for tests and diagnostics). */
  connections(userId: string): number
}

export async function createRealtimeHub(options: {
  db: Db
  databaseUrl: string
  auth: Auth
  /** Origins whose pages may open a socket. */
  origins: Set<string>
  sweepIntervalMs?: number
  listener?: ListenerTimings
}): Promise<RealtimeHub> {
  const { db, databaseUrl, auth, origins } = options
  const byUser = new Map<string, Set<Client>>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 })

  const frameOf = (event: RealtimeEvent) => JSON.stringify({ type: 'event', ...event })
  const listener = await listen({
    databaseUrl,
    channel: CHANNEL,
    timings: options.listener,
    onNotification(payload) {
      const notification = Notification.safeParse((() => { try { return JSON.parse(payload) } catch { return null } })())
      if (!notification.success) return console.error('[realtime] ignored a notification that is not one of the events')
      const { userIds, ...event } = notification.data
      const frame = frameOf(event)
      for (const userId of userIds) for (const client of byUser.get(userId) ?? []) client.socket.send(frame)
    },
    // Nobody here heard what was published while the subscription was gone, so everyone reads again.
    onResubscribed() {
      const frame = frameOf({ event: 'changed' })
      for (const clients of byUser.values()) for (const client of clients) client.socket.send(frame)
    },
  })

  /** The live session behind a cookie or bearer token, if any. A failed lookup counts as none. */
  const sessionOf = (headers: Headers) => readSession(auth, headers).then(
    session => (session && !session.banned ? session : null),
    (error: unknown) => {
      console.error('[realtime] session lookup failed', error)
      return null
    },
  )
  type Session = NonNullable<Awaited<ReturnType<typeof sessionOf>>>

  const reject = (socket: WebSocket, code: string) => {
    socket.send(JSON.stringify({ type: 'error', code }))
    socket.close(4001, code)
  }

  function accept(socket: WebSocket, session: Session | null) {
    let client: Client | null = null
    let checking = false
    const admit = (found: Session) => {
      const admitted = client = { socket, userId: found.id, sessionId: found.sessionId, alive: true }
      byUser.set(found.id, (byUser.get(found.id) ?? new Set()).add(admitted))
      socket.send(JSON.stringify({ type: 'ready' }))
    }
    const authTimer = setTimeout(() => { if (!client) reject(socket, 'auth_timeout') }, AUTH_TIMEOUT_MS)

    socket.on('pong', () => { if (client) client.alive = true })
    socket.on('message', async raw => {
      const message = ClientMessage.safeParse((() => { try { return JSON.parse(String(raw)) } catch { return null } })())
      if (client || checking || !message.success) return reject(socket, 'bad_message')
      checking = true
      const found = await sessionOf(new Headers({ Authorization: `Bearer ${message.data.token}` }))
      if (socket.readyState !== WebSocket.OPEN) return
      if (!found) return reject(socket, 'unauthenticated')
      admit(found)
    })
    socket.on('close', () => {
      clearTimeout(authTimer)
      if (!client) return
      const set = byUser.get(client.userId)
      set?.delete(client)
      if (set?.size === 0) byUser.delete(client.userId)
    })
    if (session) admit(session)
  }

  // Drops dead connections, and closes sockets whose session has ended since they connected
  // (sign-out, expiry, password reset, ban, deletion). Until the next sweep such a socket still
  // receives events.
  async function sweep() {
    const clients = [...byUser.values()].flatMap(set => [...set])
    for (const client of clients) {
      if (!client.alive) { client.socket.terminate(); continue }
      client.alive = false
      client.socket.ping()
    }
    const live = await liveSessionIds(db, clients.map(client => client.sessionId))
    for (const client of clients) if (!live.has(client.sessionId)) reject(client.socket, 'unauthenticated')
  }
  const sweeper = setInterval(
    () => void sweep().catch(error => console.error('[realtime] sweep failed', error)),
    options.sweepIntervalMs ?? SWEEP_INTERVAL_MS,
  )

  return {
    publish: notifyOnly.publish,
    attach(server: Server) {
      server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        const { origin } = request.headers
        // Compared as sent, not parsed: a target such as `//` is no URL, and an exception thrown
        // here would end the process.
        const path = request.url?.split('?')[0]
        // A browser attaches the session cookie to a socket opened by any page, so only ours may open one.
        if (path !== REALTIME_PATH || (origin !== undefined && !origins.has(origin))) return socket.destroy()
        // So would an error on the raw socket while nothing listens to it, which is the case until
        // the handshake: a client can reset the connection during the lookup.
        const ignore = () => {}
        socket.on('error', ignore)
        void sessionOf(fromNodeHeaders(request.headers)).then(session => {
          socket.off('error', ignore)
          wss.handleUpgrade(request, socket, head, ws => accept(ws, session))
        })
      })
    },
    connections: userId => byUser.get(userId)?.size ?? 0,
    async close() {
      clearInterval(sweeper)
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
      await listener.close()
    },
  }
}
