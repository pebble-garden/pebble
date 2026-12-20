import { readFile } from 'node:fs/promises'
import bcrypt from 'bcryptjs'
import pg from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { importLegacy } from '../../tools/legacy-import/import.js'
import { ADMIN_URL, TEST_DB_NAME, testDatabaseUrl } from '../db-url.js'

// A database with the old schema (`old-schema.sql`), built afresh for each test file and emptied
// before each test, and builders for the old rows the import reads. The `production` variant
// replaces the tables production holds differently (`old-schema-production.sql`).

const NAME = `${TEST_DB_NAME}_legacy`
const SCHEMAS = ['auth', 'public', 'photo_private', 'garden_private', 'usage_private', 'safety_private', 'social_private', 'matching_private', 'location_private', 'ingestion_private']

export const legacyUrl = () => {
  const url = new URL(ADMIN_URL)
  url.pathname = `/${NAME}`
  return url.toString()
}

/** The password every old user made with `oldUser` has, unless given another. */
export const OLD_PASSWORD = 'old-password-123'
// Hashed once: bcrypt is slow on purpose. Cost 4 keeps the tests fast.
const OLD_HASH = bcrypt.hashSync(OLD_PASSWORD, 4)

/** A baseline JPEG like the ones the old API stored. */
export function oldJpeg(options: { width?: number, height?: number, progressive?: boolean, red?: number } = {}) {
  const { width = 256, height = 320, progressive = false, red = 200 } = options
  return sharp({ create: { width, height, channels: 3, background: { r: red, g: 120, b: 80 } } }).jpeg({ quality: 80, progressive }).toBuffer()
}

export function createLegacy(options: { variant?: 'migrations' | 'production' } = {}) {
  let client: pg.Client
  let tables: string[] = []

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL })
    await admin.connect()
    // Kept between runs like the test database itself: dropping a database makes the server
    // write a checkpoint, which can take longer than a test hook may.
    const { rowCount } = await admin.query('select 1 from pg_database where datname = $1', [NAME])
    if (rowCount === 0) await admin.query(`create database ${NAME}`)
    await admin.end()
    client = new pg.Client({ connectionString: legacyUrl() })
    await client.connect()
    await client.query(`drop schema if exists ${SCHEMAS.join(', ')} cascade; create schema public`)
    await client.query(await readFile(new URL('./old-schema.sql', import.meta.url), 'utf8'))
    if (options.variant === 'production') await client.query(await readFile(new URL('./old-schema-production.sql', import.meta.url), 'utf8'))
    const { rows } = await client.query<{ name: string }>(
      "select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = any($1)", [SCHEMAS])
    tables = rows.map(row => row.name)
  })
  beforeEach(async () => {
    await client.query(`truncate ${tables.join(', ')} restart identity cascade`)
  })
  afterAll(() => client.end())

  const query = async <Row extends object = Record<string, unknown>>(text: string, values: unknown[] = []) => (await client.query<Row>(text, values)).rows

  /** Inserts one row into an old table. */
  async function insert(table: string, row: Record<string, unknown>) {
    const columns = Object.keys(row)
    const values = Object.values(row).map(value => (typeof value === 'object' && value !== null && !(value instanceof Date) && !Buffer.isBuffer(value) && !Array.isArray(value) ? JSON.stringify(value) : value))
    await client.query(`insert into ${table} (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`, values)
  }

  /** A confirmed old user with a bcrypt password. */
  async function oldUser(row: Record<string, unknown> = {}) {
    const id = (row.id as string | undefined) ?? crypto.randomUUID()
    const user = { id, email: `old-${id.slice(0, 8)}@example.edu`, encrypted_password: OLD_HASH, email_confirmed_at: new Date('2026-09-01T10:00:00Z'), created_at: new Date('2026-09-01T09:00:00.123456Z'), updated_at: new Date('2026-09-02T09:00:00Z'), ...row }
    await insert('auth.users', user)
    return user as typeof user & { id: string, email: string }
  }

  /** A user who finished onboarding in the old app: both profile tables and the four account switches. */
  async function oldMember(row: Record<string, unknown> = {}, profile: Record<string, unknown> = {}) {
    const user = await oldUser(row)
    const username = `member${user.id.slice(0, 6)}`
    await insert('public.account_profiles', { id: user.id, username, display_name: 'Old Member', bio: 'Here a while.' })
    await insert('public.profiles', { id: user.id, username, display_name: 'Old Member', birthdate: '2000-03-04', location_city: 'Stony Brook', ...profile })
    await insert('public.account_settings', {
      user_id: user.id,
      preferences: { intents: [], usual: [], distance: '', group: '' },
      settings: { notifications: true, availability: true, discoverable: true, location: false },
    })
    return user
  }

  return { url: legacyUrl, query, insert, oldUser, oldMember, run: () => importLegacy({ from: legacyUrl(), to: testDatabaseUrl() }) }
}
