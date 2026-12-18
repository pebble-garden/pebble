import { sql } from 'drizzle-orm'
import { check, customType, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const citext = customType<{ data: string }>({ dataType: () => 'citext' })
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })
const timestamptz = (name: string) => timestamp(name, { withTimezone: true })

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: citext('email').notNull().unique(),
  emailConfirmedAt: timestamptz('email_confirmed_at'),
  // argon2id ($argon2id$…) for new passwords; bcrypt ($2…) for accounts migrated from Supabase.
  // Null for accounts that only sign in with Google.
  passwordHash: text('password_hash'),
  bannedUntil: timestamptz('banned_until'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}, table => [
  check('users_email_length', sql`char_length(${table.email}::text) between 3 and 254`),
])

export const identities = pgTable('identities', {
  provider: text('provider', { enum: ['google'] }).notNull(),
  providerUserId: text('provider_user_id').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  email: citext('email'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.provider, table.providerUserId] }),
  check('identities_provider', sql`${table.provider} in ('google')`),
  index('identities_user').on(table.userId),
])

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  // Last time the user proved who they are (password, emailed link or code, Google).
  // Sensitive changes such as a new password require this to be recent.
  authenticatedAt: timestamptz('authenticated_at').notNull().defaultNow(),
  lastRefreshedAt: timestamptz('last_refreshed_at').notNull().defaultNow(),
  expiresAt: timestamptz('expires_at').notNull(),
  revokedAt: timestamptz('revoked_at'),
  userAgent: text('user_agent'),
}, table => [
  index('sessions_user').on(table.userId).where(sql`${table.revokedAt} is null`),
])

// Refresh tokens rotate on every use. A used token may be replayed for a short grace period
// (concurrent tabs) and yields a fresh token; replay after that revokes the whole session.
export const refreshTokens = pgTable('refresh_tokens', {
  tokenHash: bytea('token_hash').primaryKey(),
  sessionId: uuid('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  usedAt: timestamptz('used_at'),
}, table => [
  index('refresh_tokens_session').on(table.sessionId),
])

export const authCodePurposes = [
  'confirm_email', 'reset_password', 'reauthenticate', 'email_change_old', 'email_change_new', 'oauth_exchange', 'oauth_state',
] as const
export type AuthCodePurpose = (typeof authCodePurposes)[number]

// Single-use secrets sent by email or handed to the app after Google sign-in. Only hashes are stored.
export const authCodes = pgTable('auth_codes', {
  tokenHash: bytea('token_hash').primaryKey(),
  purpose: text('purpose', { enum: authCodePurposes }).notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  expiresAt: timestamptz('expires_at').notNull(),
  usedAt: timestamptz('used_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
}, table => [
  check('auth_codes_purpose', sql.raw(`purpose in (${authCodePurposes.map(purpose => `'${purpose}'`).join(', ')})`)),
  index('auth_codes_user_purpose').on(table.userId, table.purpose).where(sql`${table.usedAt} is null`),
  index('auth_codes_expiry').on(table.expiresAt),
])

// An email change completes only after both the old and the new address confirm it.
export const emailChanges = pgTable('email_changes', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  newEmail: citext('new_email').notNull(),
  oldConfirmedAt: timestamptz('old_confirmed_at'),
  newConfirmedAt: timestamptz('new_confirmed_at'),
  expiresAt: timestamptz('expires_at').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})
