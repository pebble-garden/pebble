import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createApp } from '../src/app.js'
import { startSession } from '../src/auth/service.js'
import { createRealtimeHub, REALTIME_PATH, type RealtimeHub } from '../src/realtime/hub.js'
import { createHarness } from './harness.js'

const h = createHarness()
let hub: RealtimeHub
let server: Server
let url: string

beforeAll(async () => {
  hub = await createRealtimeHub({ db: h.db, databaseUrl: h.env.DATABASE_URL, jwtSecret: h.env.AUTH_JWT_SECRET })
  const app = createApp({ env: h.env, db: h.db, mailer: h.mailer, realtime: hub, storage: h.storage })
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

async function user(email: string) {
  const row = await h.db.insertInto('users').values({ email, email_confirmed_at: new Date() }).returning('id').executeTakeFirstOrThrow()
  return startSession(h, h.db, row.id, undefined)
}

/** Opens a socket, authenticates, and collects every frame it receives. */
async function connect(token: string) {
  const socket = new WebSocket(url)
  const frames: Array<Record<string, unknown>> = []
  socket.on('message', raw => frames.push(JSON.parse(String(raw))))
  await new Promise(resolve => socket.once('open', resolve))
  socket.send(JSON.stringify({ type: 'auth', token }))
  await waitFor(() => frames.length > 0)
  return { socket, frames }
}

async function waitFor(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('realtime', () => {
  it('delivers events only to the addressed user, after commit', async () => {
    const ada = await user('ada@example.edu')
    const bo = await user('bo@example.edu')
    const a = await connect(ada.accessToken)
    const b = await connect(bo.accessToken)
    expect(a.frames[0]).toEqual({ type: 'ready' })

    await h.db.transaction().execute(async tx => {
      await hub.publish(tx, [ada.user.id], { event: 'changed' })
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(a.frames).toHaveLength(1) // not delivered before commit
    })
    await waitFor(() => a.frames.length === 2)
    expect(a.frames[1]).toEqual({ type: 'event', event: 'changed' })

    await h.db.transaction().execute(async tx => {
      await hub.publish(tx, [ada.user.id], { event: 'changed' })
      throw new Error('rollback')
    }).catch(() => {})
    await hub.publish(h.db, [bo.user.id], { event: 'typing', data: { conversationId: 'c1', userId: ada.user.id, typing: true } })
    await waitFor(() => b.frames.length === 2)
    expect(b.frames[1]).toMatchObject({ event: 'typing', data: { typing: true } })
    expect(a.frames).toHaveLength(2) // rolled-back event never arrived
    a.socket.close()
    b.socket.close()
  })

  it('rejects signed-out sessions', async () => {
    const ada = await user('ada@example.edu')
    await h.db.updateTable('sessions').set({ revoked_at: new Date() }).execute()
    const { frames, socket } = await connect(ada.accessToken)
    expect(frames[0]).toEqual({ type: 'error', code: 'unauthenticated' })
    await waitFor(() => socket.readyState === WebSocket.CLOSED)
  })
})
