import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { sql } from 'drizzle-orm'
import pg from 'pg'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { sessionIsActive } from '../auth/service.js'
import { verifyAccessToken } from '../auth/tokens.js'
import type { Db, Queryable } from '../db/index.js'

export const REALTIME_PATH = '/api/realtime'
const CHANNEL = 'pebble_realtime'
const AUTH_TIMEOUT_MS = 10_000
const PING_INTERVAL_MS = 30_000

/**
 * Server → client messages:
 *   { type: 'ready' }                                   after a successful auth message
 *   { type: 'event', event: 'changed' }                 something the user can see changed; refetch
 *   { type: 'event', event: 'typing', data: {...} }     typing indicator
 *   { type: 'error', code }                             then the socket closes
 * Client → server: { type: 'auth', token } — first within 10 s, again after each token refresh.
 */
export type RealtimeEvent =
  | { event: 'changed' }
  | { event: 'typing', data: { conversationId: string, userId: string, typing: boolean } }

export interface Realtime {
  /**
   * Queues an event for the given users. When `db` is a transaction the event is delivered only
   * if it commits (Postgres NOTIFY semantics).
   */
  publish(db: Queryable, userIds: string[], event: RealtimeEvent): Promise<void>
}

const ClientMessage = z.object({ type: z.literal('auth'), token: z.string().min(1).max(4096) }).strict()

/** Publishes without listening; used by tests and processes that never hold sockets. */
export const notifyOnly: Realtime = {
  async publish(db, userIds, event) {
    const unique = [...new Set(userIds)]
    if (unique.length === 0) return
    await db.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify({ userIds: unique, ...event })})`)
  },
}

interface Client {
  socket: WebSocket
  userId: string | null
  sessionId: string | null
  expiresAt: number
  alive: boolean
}

export interface RealtimeHub extends Realtime {
  attach(server: Server): void
  close(): Promise<void>
  /** Sockets currently authenticated for a user (for tests and diagnostics). */
  connections(userId: string): number
}

export async function createRealtimeHub(options: { db: Db, databaseUrl: string, jwtSecret: string }): Promise<RealtimeHub> {
  const { db, databaseUrl, jwtSecret } = options
  const byUser = new Map<string, Set<Client>>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 })

  const listener = new pg.Client({ connectionString: databaseUrl })
  await listener.connect()
  await listener.query(`listen ${CHANNEL}`)
  listener.on('notification', message => {
    if (message.channel !== CHANNEL || !message.payload) return
    let parsed: { userIds: string[] } & RealtimeEvent
    try { parsed = JSON.parse(message.payload) } catch { return }
    const { userIds, ...event } = parsed
    const frame = JSON.stringify({ type: 'event', ...event })
    for (const userId of userIds) for (const client of byUser.get(userId) ?? []) {
      if (client.expiresAt > Date.now()) client.socket.send(frame)
    }
  })

  const forget = (client: Client) => {
    if (!client.userId) return
    const set = byUser.get(client.userId)
    set?.delete(client)
    if (set?.size === 0) byUser.delete(client.userId)
  }

  wss.on('connection', (socket: WebSocket) => {
    const client: Client = { socket, userId: null, sessionId: null, expiresAt: 0, alive: true }
    const fail = (code: string) => {
      socket.send(JSON.stringify({ type: 'error', code }))
      socket.close(4001, code)
    }
    const authTimer = setTimeout(() => { if (!client.userId) fail('auth_timeout') }, AUTH_TIMEOUT_MS)
    socket.on('pong', () => { client.alive = true })
    socket.on('message', async raw => {
      const parsed = ClientMessage.safeParse((() => { try { return JSON.parse(String(raw)) } catch { return null } })())
      if (!parsed.success) return fail('bad_message')
      const claims = await verifyAccessToken(jwtSecret, parsed.data.token)
      if (!claims || !(await sessionIsActive(db, claims.sub, claims.sid))) return fail('unauthenticated')
      if (client.userId && client.userId !== claims.sub) return fail('user_changed')
      clearTimeout(authTimer)
      const payload = JSON.parse(Buffer.from(parsed.data.token.split('.')[1]!, 'base64url').toString()) as { exp: number }
      client.expiresAt = payload.exp * 1000
      client.sessionId = claims.sid
      if (!client.userId) {
        client.userId = claims.sub
        const set = byUser.get(claims.sub) ?? new Set()
        set.add(client)
        byUser.set(claims.sub, set)
      }
      socket.send(JSON.stringify({ type: 'ready' }))
    })
    socket.on('close', () => { clearTimeout(authTimer); forget(client) })
  })

  // Drop dead sockets, and sockets whose token expired without a fresh auth message.
  const heartbeat = setInterval(() => {
    for (const set of byUser.values()) for (const client of set) {
      if (!client.alive || client.expiresAt <= Date.now()) { client.socket.terminate(); forget(client); continue }
      client.alive = false
      client.socket.ping()
    }
  }, PING_INTERVAL_MS)

  return {
    publish: notifyOnly.publish,
    attach(server: Server) {
      server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (new URL(request.url ?? '/', 'http://localhost').pathname !== REALTIME_PATH) return socket.destroy()
        wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request))
      })
    },
    connections: userId => byUser.get(userId)?.size ?? 0,
    async close() {
      clearInterval(heartbeat)
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
      await listener.end()
    },
  }
}
