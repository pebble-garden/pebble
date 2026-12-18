import { sql } from 'drizzle-orm'
import { boolean, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

// Better Auth's tables. It reads and writes them through its Drizzle adapter, which addresses
// each column by the property name used here, so the property names are Better Auth's field
// names and must not be renamed. Column names and everything else are ours.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true })
const id = () => uuid('id').primaryKey().defaultRandom()
const userId = () => uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' })

export const users = pgTable('users', {
  id: id(),
  // Better Auth requires a name. Pebble keeps names in profiles, so it is empty unless Google gave one.
  name: text('name').notNull().default(''),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  // A time in the future blocks signing in and every existing session.
  bannedUntil: timestamptz('banned_until'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}, table => [
  // Better Auth looks addresses up in lower case, so one stored in any other case could never sign in.
  check('users_email_lowercase', sql`${table.email} = lower(${table.email})`),
  // 'infinity' would read as banned in SQL and as an invalid Date, so not banned, in the API.
  check('users_banned_until_finite', sql`isfinite(${table.bannedUntil})`),
])

export const sessions = pgTable('sessions', {
  id: id(),
  userId: userId(),
  token: text('token').notNull().unique(),
  expiresAt: timestamptz('expires_at').notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}, table => [
  index('sessions_user_id_index').on(table.userId),
])

// One row per way of signing in. `providerId` is 'credential' for a password (the hash is in
// `password` and `accountId` repeats the user id) or 'google' (`accountId` is the Google subject).
export const accounts = pgTable('accounts', {
  id: id(),
  userId: userId(),
  providerId: text('provider_id').notNull(),
  accountId: text('account_id').notNull(),
  // argon2id for passwords set here; bcrypt for accounts migrated from Supabase.
  password: text('password'),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamptz('access_token_expires_at'),
  refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
  scope: text('scope'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}, table => [
  index('accounts_user_id_index').on(table.userId),
  uniqueIndex('accounts_provider_account_index').on(table.providerId, table.accountId),
])

// Short-lived secrets: password-reset tokens and Google sign-in state. `identifier` is a hash.
export const verifications = pgTable('verifications', {
  id: id(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}, table => [
  index('verifications_identifier_index').on(table.identifier),
])
