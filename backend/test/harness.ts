import { sql } from 'kysely'
import { afterAll, beforeEach } from 'vitest'
import { createApp } from '../src/app.js'
import { startSession } from '../src/auth/service.js'
import { createDb } from '../src/db/index.js'
import { loadEnv } from '../src/env.js'
import { captureMailer } from '../src/mail/mailer.js'
import { notifyOnly } from '../src/realtime/hub.js'
import { memoryStorage } from '../src/storage/memory.js'
import { testDatabaseUrl } from './db-url.js'

export const testEnv = (overrides: Record<string, string> = {}) => loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),
  APP_URL: 'http://app.test',
  API_URL: 'http://api.test',
  CORS_ORIGINS: 'http://app.test,https://localhost',
  AUTH_JWT_SECRET: 'test-secret-test-secret-test-secret-0123456789',
  S3_ENDPOINT: 'http://storage.test',
  S3_BUCKET: 'test',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
  ...overrides,
})

/**
 * One app + database handle per test file. Every table except migration bookkeeping is
 * truncated before each test.
 */
export function createHarness(envOverrides: Record<string, string> = {}) {
  const env = testEnv(envOverrides)
  const { db } = createDb(env.DATABASE_URL, 4)
  const mailer = captureMailer()
  const storage = memoryStorage()
  const app = createApp({ env, db, mailer, realtime: notifyOnly, storage })

  beforeEach(async () => {
    mailer.clear()
    storage.objects.clear()
    const tables = await sql<{ name: string }>`
      select quote_ident(table_schema) || '.' || quote_ident(table_name) as name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE' and table_name <> 'schema_migrations'`.execute(db)
    if (tables.rows.length) await sql.raw(`truncate ${tables.rows.map(row => row.name).join(', ')} restart identity cascade`).execute(db)
  })
  afterAll(async () => { await db.destroy() })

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
    const { id } = await db.insertInto('users').values({ email, email_confirmed_at: new Date() }).returning('id').executeTakeFirstOrThrow()
    const session = await startSession({ env, db, mailer }, db, id, undefined)
    return { id, email, token: session.accessToken }
  }

  return { env, db, mailer, storage, app, request, user }
}

/** Pulls the `token` query parameter out of the last link mailed to `to`. */
export function tokenFromMail(text: string | undefined) {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(text ?? '')
  if (!match) throw new Error(`no token link in mail: ${text}`)
  return match[1]!
}
