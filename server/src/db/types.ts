import type { ColumnType, Generated } from 'kysely'

/** Timestamps are read as Date and may be written as Date or ISO strings. */
export type Timestamp = ColumnType<Date, Date | string, Date | string>
type Defaulted<T> = ColumnType<T, T | undefined, T>

export interface UsersTable {
  id: Generated<string>
  email: string
  email_confirmed_at: Timestamp | null
  password_hash: string | null
  banned_until: Timestamp | null
  created_at: Defaulted<Date>
  updated_at: Defaulted<Date>
}

export interface IdentitiesTable {
  provider: 'google'
  provider_user_id: string
  user_id: string
  email: string | null
  created_at: Defaulted<Date>
}

export interface SessionsTable {
  id: Generated<string>
  user_id: string
  created_at: Defaulted<Date>
  authenticated_at: Defaulted<Date>
  last_refreshed_at: Defaulted<Date>
  expires_at: Timestamp
  revoked_at: Timestamp | null
  user_agent: string | null
}

export interface RefreshTokensTable {
  token_hash: Buffer
  session_id: string
  created_at: Defaulted<Date>
  used_at: Timestamp | null
}

export type AuthCodePurpose =
  | 'confirm_email' | 'reset_password' | 'reauthenticate'
  | 'email_change_old' | 'email_change_new' | 'oauth_exchange' | 'oauth_state'

export interface AuthCodesTable {
  token_hash: Buffer
  purpose: AuthCodePurpose
  user_id: string | null
  data: Defaulted<Record<string, unknown>>
  expires_at: Timestamp
  used_at: Timestamp | null
  created_at: Defaulted<Date>
}

export interface EmailChangesTable {
  user_id: string
  new_email: string
  old_confirmed_at: Timestamp | null
  new_confirmed_at: Timestamp | null
  expires_at: Timestamp
  created_at: Defaulted<Date>
}

export interface RateLimitsTable {
  key: string
  window_start: Timestamp
  count: number
}

export interface Database {
  users: UsersTable
  identities: IdentitiesTable
  sessions: SessionsTable
  refresh_tokens: RefreshTokensTable
  auth_codes: AuthCodesTable
  email_changes: EmailChangesTable
  rate_limits: RateLimitsTable
}
