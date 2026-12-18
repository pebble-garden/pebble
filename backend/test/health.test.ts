import { createServer, type Server, type Socket } from 'node:net'
import type pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'
import { ErrorResponseSchema } from '../../shared/api.js'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/index.js'
import { reachesLeader } from '../src/db/leader.js'
import { createHarness } from './harness.js'

const h = createHarness()
const pools: pg.Pool[] = []
const servers: Server[] = []
const sockets: Socket[] = []

/** The app on a database of the test's choosing. */
function appOn(databaseUrl: string) {
  const { db, pool } = createDb(databaseUrl, 1)
  pools.push(pool)
  return { db, request: (path: string) => createApp({ ...h.deps, db }).request(path) }
}

/** The test database as a replica presents itself: every transaction on it is read-only. */
function readOnlyUrl() {
  const url = new URL(h.env.DATABASE_URL)
  url.searchParams.set('options', '-c default_transaction_read_only=on')
  return url.toString()
}

/** A server that accepts connections and never answers, as a frozen machine does. */
async function silentServer() {
  const server = createServer(socket => { sockets.push(socket) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return `postgres://pebble:pebble@127.0.0.1:${port}/pebble`
}

afterAll(async () => {
  for (const socket of sockets) socket.destroy()
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  await Promise.allSettled(pools.map(pool => pool.end()))
})

// A port nothing listens on.
const UNREACHABLE = 'postgres://pebble:pebble@127.0.0.1:1/pebble'

describe('GET /api/health', () => {
  it('answers while the database cannot be reached', async () => {
    const response = await appOn(UNREACHABLE).request('/api/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })
})

describe('a request while the database cannot be reached', () => {
  it('answers 503 database_unavailable at once, not 500', async () => {
    const user = await h.user()
    const { db, pool } = createDb(UNREACHABLE, 1)
    pools.push(pool)
    const response = await createApp({ ...h.deps, db }).request('/api/account', { headers: { Authorization: `Bearer ${user.token}` } })
    expect(response.status).toBe(503)
    expect(ErrorResponseSchema.parse(await response.json()).error.code).toBe('database_unavailable')
  })
})

describe('GET /api/ready', () => {
  it('answers 200 when the database accepts writes', async () => {
    const response = await h.request('GET', '/api/ready')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ status: 'ok' })
  })

  it('answers 503 when the database cannot be reached', async () => {
    const response = await appOn(UNREACHABLE).request('/api/ready')
    expect(response.status).toBe(503)
    expect(ErrorResponseSchema.parse(await response.json()).error.code).toBe('database_unavailable')
  })

  it('answers 503 when the database it reaches is read-only, as a replica is', async () => {
    const response = await appOn(readOnlyUrl()).request('/api/ready')
    expect(response.status).toBe(503)
    expect(ErrorResponseSchema.parse(await response.json()).error.code).toBe('database_unavailable')
  })
})

describe('reachesLeader', () => {
  it('gives up on a database that does not answer in time', async () => {
    const started = Date.now()
    expect(await reachesLeader(appOn(await silentServer()).db, 200)).toBe(false)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
