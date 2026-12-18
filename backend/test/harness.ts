import { getTableName, isTable, sql } from 'drizzle-orm'
import { afterAll, beforeEach } from 'vitest'
import { createApp } from '../src/app.js'
import { users } from '../src/auth/schema.js'
import { startSession } from '../src/auth/service.js'
import { createDb } from '../src/db/index.js'
import * as schema from '../src/db/schema.js'
import { loadEnv } from '../src/env.js'
import { captureMailer } from '../src/mail/mailer.js'
import { notifyOnly } from '../src/realtime/hub.js'
import { testDatabaseUrl } from './db-url.js'

export const testEnv = (overrides: Record<string, string> = {}) => loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),
  APP_URL: 'http://app.test',
  API_URL: 'http://api.test',
  CORS_ORIGINS: 'http://app.test,https://localhost',
  AUTH_JWT_SECRET: 'test-secret-test-secret-test-secret-0123456789',
  ...overrides,
})

const tables = Object.values<unknown>(schema).filter(isTable).map(table => `"${getTableName(table)}"`).join(', ')

/** One app + database handle per test file. Every table in the schema is truncated before each test. */
export function createHarness(envOverrides: Record<string, string> = {}) {
  const env = testEnv(envOverrides)
  const { db, pool } = createDb(env.DATABASE_URL, 4)
  const mailer = captureMailer()
  const app = createApp({ env, db, mailer, realtime: notifyOnly })

  beforeEach(async () => {
    mailer.clear()
    await db.execute(sql.raw(`truncate ${tables} restart identity cascade`))
  })
  afterAll(() => pool.end())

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
    const [row] = await db.insert(users).values({ email, emailConfirmedAt: new Date() }).returning({ id: users.id })
    const session = await startSession({ env, db, mailer }, db, row!.id, undefined)
    return { id: row!.id, email, token: session.accessToken }
  }

  return { env, db, mailer, app, request, user }
}

/** Pulls the `token` query parameter out of the last link mailed to `to`. */
export function tokenFromMail(text: string | undefined) {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(text ?? '')
  if (!match) throw new Error(`no token link in mail: ${text}`)
  return match[1]!
}
