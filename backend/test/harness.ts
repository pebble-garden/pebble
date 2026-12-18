import { makeSignature } from 'better-auth/crypto'
import { getTableName, isTable, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { createApp } from '../src/app.js'
import { createAuth } from '../src/auth/auth.js'
import { users } from '../src/auth/schema.js'
import { createDb } from '../src/db/index.js'
import * as schema from '../src/db/schema.js'
import { loadEnv } from '../src/env.js'
import { allJobs } from '../src/jobs/registry.js'
import { createJobRunner } from '../src/jobs/runner.js'
import { cannedGeocoder } from '../src/locations/canned.js'
import { captureMailer } from '../src/mail/mailer.js'
import { notifyOnly } from '../src/realtime/hub.js'
import { memoryStorage } from '../src/storage/memory.js'
import { testDatabaseUrl } from './db-url.js'

export const testEnv = (overrides: Record<string, string> = {}) => loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),
  APP_URL: 'http://app.test',
  CORS_ORIGINS: 'http://app.test,https://localhost',
  AUTH_SECRET: 'test-secret-test-secret-test-secret-0123456789',
  S3_ENDPOINT: 'http://storage.test',
  S3_BUCKET: 'test',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  ...overrides,
})

const tables = Object.values<unknown>(schema).filter(isTable).map(table => `"${getTableName(table)}"`).join(', ')

/**
 * One app + database handle per test file. Every table in the schema is truncated and every
 * queued job deleted before each test. Queued jobs run only when a test calls `h.jobs.drain()`;
 * scheduled jobs never fire.
 */
export function createHarness(envOverrides: Record<string, string> = {}) {
  const env = testEnv(envOverrides)
  const { db, pool } = createDb(env.DATABASE_URL, 4)
  const mailer = captureMailer()
  const storage = memoryStorage()
  const auth = createAuth({ env, db, mailer })
  const jobs = createJobRunner(env.DATABASE_URL, { log: () => {}, schedules: false, pollingIntervalSeconds: 3600 })
  const geocoder = cannedGeocoder()
  const deps = { env, db, mailer, realtime: notifyOnly, storage, auth, jobs, geocoder }
  const app = createApp(deps)

  beforeAll(() => jobs.start(allJobs(deps)))
  beforeEach(async () => {
    mailer.clear()
    storage.objects.clear()
    geocoder.reset()
    await jobs.clear()
    await db.execute(sql.raw(`truncate ${tables} restart identity cascade`))
  })
  afterAll(async () => {
    await jobs.stop()
    await pool.end()
  })

  async function request(method: string, path: string, options: { body?: unknown, token?: string, headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...options.headers }
    if (options.body !== undefined) headers['Content-Type'] = 'application/json'
    if (options.token) headers.Authorization = `Bearer ${options.token}`
    const response = await app.request(path, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) })
    const text = await response.text()
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }
  }

  /** A confirmed, signed-in user created directly in the database. Pass `token` to `request`. */
  async function user(options: { email?: string } = {}) {
    const email = options.email ?? `user-${crypto.randomUUID().slice(0, 8)}@example.edu`
    const [row] = await db.insert(users).values({ email, emailVerified: true }).returning({ id: users.id })
    const session = await (await auth.$context).internalAdapter.createSession(row!.id)
    // The bearer token a client would have received: the session token and its signature.
    return { id: row!.id, email, token: `${session.token}.${await makeSignature(session.token, env.AUTH_SECRET)}` }
  }

  return { env, db, mailer, storage, auth, jobs, geocoder, deps, app, request, user }
}

/** Pulls the `token` query parameter out of a mailed link. */
export function tokenFromMail(text: string | undefined) {
  const match = /[?&]token=([A-Za-z0-9._-]+)/.exec(text ?? '')
  if (!match) throw new Error(`no token link in mail: ${text}`)
  return match[1]!
}
