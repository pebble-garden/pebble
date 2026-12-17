import { sql } from 'kysely'
import type { Db, Queryable } from '../db/index.js'
import type { AuthCodePurpose } from '../db/types.js'
import type { Env } from '../env.js'
import { ApiError, badRequest, conflict, forbidden, unauthorized } from '../http/errors.js'
import { hit } from '../http/rate-limit.js'
import type { Mailer } from '../mail/mailer.js'
import * as templates from '../mail/templates.js'
import { randomToken, sha256, sixDigitCode } from './crypto.js'
import { burnPasswordCheck, hashPassword, needsRehash, verifyPassword } from './passwords.js'
import { ACCESS_TOKEN_SECONDS, signAccessToken } from './tokens.js'

export const SESSION_IDLE_DAYS = 60
/** A used refresh token may be replayed this long after first use (parallel tabs, retries). */
export const REFRESH_REUSE_GRACE_SECONDS = 10
/** Password changes without a code need a sign-in at least this recent. */
export const RECENT_AUTH_HOURS = 24

const HOUR = 3600
const lifetimes: Record<AuthCodePurpose, number> = {
  confirm_email: 24 * HOUR,
  reset_password: HOUR,
  reauthenticate: 10 * 60,
  email_change_old: 24 * HOUR,
  email_change_new: 24 * HOUR,
  oauth_exchange: 2 * 60,
  oauth_state: 10 * 60,
}

export interface AuthDeps {
  db: Db
  env: Env
  mailer: Mailer
}

export interface SessionResponse {
  accessToken: string
  refreshToken: string
  expiresIn: number
  user: PublicUser
}

export interface PublicUser {
  id: string
  email: string
  emailConfirmed: boolean
  hasPassword: boolean
  providers: Array<'email' | 'google'>
  createdAt: string
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

const linkExpired = () => badRequest('link_expired', 'This link is invalid or has expired. Request a new one.')

// ---------------------------------------------------------------------------------------------
// One-time codes

async function createCode(db: Queryable, purpose: AuthCodePurpose, userId: string | null, data: Record<string, unknown> = {}, secret = randomToken()) {
  await db.insertInto('auth_codes').values({
    token_hash: sha256(secret),
    purpose,
    user_id: userId,
    data,
    expires_at: new Date(Date.now() + lifetimes[purpose] * 1000),
  }).execute()
  return secret
}

/** Marks an unused, unexpired code as used and returns it, or null. */
async function consumeCode(db: Queryable, purpose: AuthCodePurpose, secret: string, userId?: string) {
  let query = db.updateTable('auth_codes')
    .set({ used_at: sql`now()` })
    .where('token_hash', '=', sha256(secret))
    .where('purpose', '=', purpose)
    .where('used_at', 'is', null)
    .where('expires_at', '>', sql<Date>`now()`)
  if (userId) query = query.where('user_id', '=', userId)
  return (await query.returning(['user_id', 'data']).executeTakeFirst()) ?? null
}

/** Invalidates earlier unused codes of one purpose, so only the newest emailed link works. */
async function retireCodes(db: Queryable, userId: string, purposes: AuthCodePurpose[]) {
  await db.updateTable('auth_codes').set({ used_at: sql`now()` })
    .where('user_id', '=', userId).where('purpose', 'in', purposes).where('used_at', 'is', null).execute()
}

// ---------------------------------------------------------------------------------------------
// Sessions

async function publicUser(db: Queryable, userId: string): Promise<PublicUser> {
  const user = await db.selectFrom('users').select(['id', 'email', 'email_confirmed_at', 'password_hash', 'created_at'])
    .where('id', '=', userId).executeTakeFirstOrThrow()
  const identities = await db.selectFrom('identities').select('provider').where('user_id', '=', userId).execute()
  return {
    id: user.id,
    email: user.email,
    emailConfirmed: user.email_confirmed_at !== null,
    hasPassword: user.password_hash !== null,
    providers: [...(user.password_hash ? ['email' as const] : []), ...identities.map(identity => identity.provider)],
    createdAt: user.created_at.toISOString(),
  }
}

async function issueRefreshToken(db: Queryable, sessionId: string) {
  const token = randomToken()
  await db.insertInto('refresh_tokens').values({ token_hash: sha256(token), session_id: sessionId }).execute()
  return token
}

export async function startSession(deps: AuthDeps, db: Queryable, userId: string, userAgent: string | undefined): Promise<SessionResponse> {
  const session = await db.insertInto('sessions').values({
    user_id: userId,
    expires_at: sql<Date>`now() + make_interval(days => ${SESSION_IDLE_DAYS})`,
    user_agent: userAgent?.slice(0, 400) ?? null,
  }).returning('id').executeTakeFirstOrThrow()
  return sessionResponse(deps, db, userId, session.id, await issueRefreshToken(db, session.id))
}

async function sessionResponse(deps: AuthDeps, db: Queryable, userId: string, sessionId: string, refreshToken: string): Promise<SessionResponse> {
  return {
    accessToken: await signAccessToken(deps.env.AUTH_JWT_SECRET, { sub: userId, sid: sessionId }),
    refreshToken,
    expiresIn: ACCESS_TOKEN_SECONDS,
    user: await publicUser(db, userId),
  }
}

/** True when the session exists, is not revoked or expired, and its user may sign in. */
export async function sessionIsActive(db: Queryable, userId: string, sessionId: string) {
  const row = await db.selectFrom('sessions').innerJoin('users', 'users.id', 'sessions.user_id')
    .select('sessions.id')
    .where('sessions.id', '=', sessionId)
    .where('sessions.user_id', '=', userId)
    .where('sessions.revoked_at', 'is', null)
    .where('sessions.expires_at', '>', sql<Date>`now()`)
    .where(eb => eb.or([eb('users.banned_until', 'is', null), eb('users.banned_until', '<=', sql<Date>`now()`)]))
    .executeTakeFirst()
  return row !== undefined
}

export async function refresh(deps: AuthDeps, token: string): Promise<SessionResponse> {
  const result = await deps.db.transaction().execute(async (tx): Promise<SessionResponse | 'reused'> => {
    const row = await tx.selectFrom('refresh_tokens')
      .innerJoin('sessions', 'sessions.id', 'refresh_tokens.session_id')
      .select(['refresh_tokens.token_hash', 'refresh_tokens.used_at', 'sessions.id as session_id', 'sessions.user_id', 'sessions.revoked_at', 'sessions.expires_at'])
      .where('refresh_tokens.token_hash', '=', sha256(token))
      .forUpdate()
      .executeTakeFirst()
    const invalid = unauthorized('invalid_refresh_token', 'Your session has ended. Sign in again.')
    if (!row || row.revoked_at || row.expires_at <= new Date()) throw invalid
    if (!(await sessionIsActive(tx, row.user_id, row.session_id))) throw invalid
    if (row.used_at) {
      const age = (Date.now() - row.used_at.getTime()) / 1000
      if (age > REFRESH_REUSE_GRACE_SECONDS) {
        // A stolen token is being replayed: end the whole session. Return instead of throwing so
        // the revocation commits.
        await tx.updateTable('sessions').set({ revoked_at: sql`now()` }).where('id', '=', row.session_id).execute()
        return 'reused'
      }
    } else {
      await tx.updateTable('refresh_tokens').set({ used_at: sql`now()` }).where('token_hash', '=', row.token_hash).execute()
    }
    await tx.updateTable('sessions').set({
      last_refreshed_at: sql`now()`,
      expires_at: sql<Date>`now() + make_interval(days => ${SESSION_IDLE_DAYS})`,
    }).where('id', '=', row.session_id).execute()
    return sessionResponse(deps, tx, row.user_id, row.session_id, await issueRefreshToken(tx, row.session_id))
  })
  if (result === 'reused') throw unauthorized('invalid_refresh_token', 'Your session has ended. Sign in again.')
  return result
}

export async function signOut(db: Queryable, sessionId: string) {
  await db.updateTable('sessions').set({ revoked_at: sql`now()` }).where('id', '=', sessionId).where('revoked_at', 'is', null).execute()
}

async function revokeOtherSessions(db: Queryable, userId: string, keepSessionId?: string) {
  let query = db.updateTable('sessions').set({ revoked_at: sql`now()` }).where('user_id', '=', userId).where('revoked_at', 'is', null)
  if (keepSessionId) query = query.where('id', '!=', keepSessionId)
  await query.execute()
}

// ---------------------------------------------------------------------------------------------
// Email + password

const appLink = (env: Env, path: string, params: Record<string, string>) => {
  const url = new URL(path, env.APP_URL)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.toString()
}

/** Per-address throttle on outgoing auth mail: one per minute, five per hour. */
async function throttleMail(db: Queryable, email: string) {
  try {
    await hit(db, { name: 'mail.minute', max: 1, windowSeconds: 60 }, email)
    await hit(db, { name: 'mail.hour', max: 5, windowSeconds: HOUR }, email)
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) return false
    throw error
  }
}

async function sendConfirmation(deps: AuthDeps, db: Queryable, userId: string, email: string) {
  if (!(await throttleMail(db, email))) return
  await retireCodes(db, userId, ['confirm_email'])
  const token = await createCode(db, 'confirm_email', userId)
  await deps.mailer.send(templates.confirmEmail(email, appLink(deps.env, '/auth/confirm', { token })))
}

/**
 * Always succeeds without revealing whether the address already has an account. New and
 * unconfirmed accounts get a confirmation link; confirmed accounts get a notice instead.
 */
export async function signUp(deps: AuthDeps, rawEmail: string, password: string) {
  const email = normalizeEmail(rawEmail)
  const passwordHash = await hashPassword(password)
  await deps.db.transaction().execute(async tx => {
    const existing = await tx.selectFrom('users').select(['id', 'email_confirmed_at']).where('email', '=', email).forUpdate().executeTakeFirst()
    if (existing?.email_confirmed_at) {
      if (await throttleMail(tx, email)) await deps.mailer.send(templates.signUpAttemptOnExistingAccount(email, appLink(deps.env, '/login', {})))
      return
    }
    const userId = existing
      ? (await tx.updateTable('users').set({ password_hash: passwordHash, updated_at: sql`now()` }).where('id', '=', existing.id).returning('id').executeTakeFirstOrThrow()).id
      : (await tx.insertInto('users').values({ email, password_hash: passwordHash }).returning('id').executeTakeFirstOrThrow()).id
    await sendConfirmation(deps, tx, userId, email)
  })
}

export async function resendConfirmation(deps: AuthDeps, rawEmail: string) {
  const email = normalizeEmail(rawEmail)
  const user = await deps.db.selectFrom('users').select(['id', 'email_confirmed_at']).where('email', '=', email).executeTakeFirst()
  if (user && !user.email_confirmed_at) await sendConfirmation(deps, deps.db, user.id, email)
}

export async function confirmEmail(deps: AuthDeps, token: string, userAgent?: string) {
  return deps.db.transaction().execute(async tx => {
    const code = await consumeCode(tx, 'confirm_email', token)
    if (!code?.user_id) throw linkExpired()
    await tx.updateTable('users').set({ email_confirmed_at: sql`coalesce(email_confirmed_at, now())`, updated_at: sql`now()` }).where('id', '=', code.user_id).execute()
    return startSession(deps, tx, code.user_id, userAgent)
  })
}

export async function signIn(deps: AuthDeps, rawEmail: string, password: string, userAgent?: string) {
  const email = normalizeEmail(rawEmail)
  const user = await deps.db.selectFrom('users').select(['id', 'password_hash', 'email_confirmed_at', 'banned_until']).where('email', '=', email).executeTakeFirst()
  const invalid = badRequest('invalid_credentials', 'Email or password is incorrect.')
  if (!user?.password_hash) {
    await burnPasswordCheck(password)
    throw invalid
  }
  if (!(await verifyPassword(user.password_hash, password))) throw invalid
  if (!user.email_confirmed_at) throw forbidden('email_not_confirmed', 'Confirm your email address before signing in.')
  if (user.banned_until && user.banned_until > new Date()) throw forbidden('user_banned', 'This account is suspended.')
  return deps.db.transaction().execute(async tx => {
    if (needsRehash(user.password_hash!)) {
      await tx.updateTable('users').set({ password_hash: await hashPassword(password) }).where('id', '=', user.id).execute()
    }
    return startSession(deps, tx, user.id, userAgent)
  })
}

export async function forgotPassword(deps: AuthDeps, rawEmail: string) {
  const email = normalizeEmail(rawEmail)
  const user = await deps.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst()
  if (!user || !(await throttleMail(deps.db, email))) return
  await retireCodes(deps.db, user.id, ['reset_password'])
  const token = await createCode(deps.db, 'reset_password', user.id)
  await deps.mailer.send(templates.resetPassword(email, appLink(deps.env, '/auth/reset', { token })))
}

/** Sets a new password from an emailed reset link, ends every other session and signs in. */
export async function resetPassword(deps: AuthDeps, token: string, password: string, userAgent?: string) {
  const passwordHash = await hashPassword(password)
  return deps.db.transaction().execute(async tx => {
    const code = await consumeCode(tx, 'reset_password', token)
    if (!code?.user_id) throw linkExpired()
    // The link proves ownership of the address, so it also confirms an unconfirmed account.
    await tx.updateTable('users').set({
      password_hash: passwordHash,
      email_confirmed_at: sql`coalesce(email_confirmed_at, now())`,
      updated_at: sql`now()`,
    }).where('id', '=', code.user_id).execute()
    await revokeOtherSessions(tx, code.user_id)
    return startSession(deps, tx, code.user_id, userAgent)
  })
}

/** Emails a six-digit code that authorizes one sensitive change from an older session. */
export async function sendReauthenticationCode(deps: AuthDeps, userId: string) {
  const user = await deps.db.selectFrom('users').select('email').where('id', '=', userId).executeTakeFirstOrThrow()
  if (!(await throttleMail(deps.db, user.email))) throw new ApiError(429, 'rate_limited', 'A code was sent recently. Check your email or wait a minute.')
  await retireCodes(deps.db, userId, ['reauthenticate'])
  const code = sixDigitCode()
  await createCode(deps.db, 'reauthenticate', userId, {}, code)
  await deps.mailer.send(templates.reauthenticationCode(user.email, code))
}

/** Changes the password. Needs a sign-in within RECENT_AUTH_HOURS, or an emailed code. */
export async function changePassword(deps: AuthDeps, userId: string, sessionId: string, password: string, code: string | undefined) {
  const user = await deps.db.selectFrom('users').select('password_hash').where('id', '=', userId).executeTakeFirstOrThrow()
  if (user.password_hash && (await verifyPassword(user.password_hash, password))) {
    throw badRequest('same_password', 'Choose a password different from your current one.')
  }
  const passwordHash = await hashPassword(password)
  await deps.db.transaction().execute(async tx => {
    const session = await tx.selectFrom('sessions').select('authenticated_at').where('id', '=', sessionId).executeTakeFirstOrThrow()
    const recent = Date.now() - session.authenticated_at.getTime() < RECENT_AUTH_HOURS * HOUR * 1000
    if (code !== undefined) {
      await hit(tx, { name: 'auth.reauth-check', max: 5, windowSeconds: 600 }, userId)
      if (!(await consumeCode(tx, 'reauthenticate', code, userId))) {
        throw badRequest('reauthentication_not_valid', 'That code is incorrect or has expired.')
      }
    } else if (!recent) {
      throw unauthorized('reauthentication_needed', 'Enter the code we email you to confirm this change.')
    }
    await tx.updateTable('users').set({ password_hash: passwordHash, updated_at: sql`now()` }).where('id', '=', userId).execute()
    await tx.updateTable('sessions').set({ authenticated_at: sql`now()` }).where('id', '=', sessionId).execute()
    await revokeOtherSessions(tx, userId, sessionId)
  })
}

/** Starts an email change; both the current and the new address receive a confirmation link. */
export async function requestEmailChange(deps: AuthDeps, userId: string, rawEmail: string) {
  const newEmail = normalizeEmail(rawEmail)
  await deps.db.transaction().execute(async tx => {
    const user = await tx.selectFrom('users').select('email').where('id', '=', userId).forUpdate().executeTakeFirstOrThrow()
    if (user.email === newEmail) throw badRequest('same_email', 'That is already your email address.')
    const taken = await tx.selectFrom('users').select('id').where('email', '=', newEmail).executeTakeFirst()
    if (taken) throw conflict('email_exists', 'Another account already uses that email address.')
    if (!(await throttleMail(tx, user.email))) throw new ApiError(429, 'rate_limited', 'An email was sent recently. Wait a minute and try again.')
    await tx.deleteFrom('email_changes').where('user_id', '=', userId).execute()
    await retireCodes(tx, userId, ['email_change_old', 'email_change_new'])
    await tx.insertInto('email_changes').values({
      user_id: userId,
      new_email: newEmail,
      expires_at: new Date(Date.now() + lifetimes.email_change_new * 1000),
    }).execute()
    const oldToken = await createCode(tx, 'email_change_old', userId, { newEmail })
    const newToken = await createCode(tx, 'email_change_new', userId, { newEmail })
    await deps.mailer.send(templates.confirmEmailChange(user.email, appLink(deps.env, '/auth/email-change', { token: oldToken }), newEmail, 'old'))
    await deps.mailer.send(templates.confirmEmailChange(newEmail, appLink(deps.env, '/auth/email-change', { token: newToken }), newEmail, 'new'))
  })
}

/** Records one side's confirmation; the address changes once both sides have confirmed. */
export async function confirmEmailChange(deps: AuthDeps, token: string): Promise<{ status: 'pending' | 'changed', email: string }> {
  return deps.db.transaction().execute(async tx => {
    const side = (await consumeCode(tx, 'email_change_old', token)) ? 'old' : (await consumeCode(tx, 'email_change_new', token)) ? 'new' : null
    const code = side && (await tx.selectFrom('auth_codes').select(['user_id', 'data']).where('token_hash', '=', sha256(token)).executeTakeFirst())
    if (!code?.user_id) throw linkExpired()
    const change = await tx.selectFrom('email_changes').selectAll().where('user_id', '=', code.user_id).forUpdate().executeTakeFirst()
    if (!change || change.expires_at <= new Date() || change.new_email !== code.data.newEmail) throw linkExpired()
    const update = side === 'old' ? { old_confirmed_at: sql<Date>`now()` } : { new_confirmed_at: sql<Date>`now()` }
    const updated = await tx.updateTable('email_changes').set(update).where('user_id', '=', code.user_id)
      .returning(['old_confirmed_at', 'new_confirmed_at', 'new_email']).executeTakeFirstOrThrow()
    if (!updated.old_confirmed_at || !updated.new_confirmed_at) return { status: 'pending', email: updated.new_email }
    const taken = await tx.selectFrom('users').select('id').where('email', '=', updated.new_email).where('id', '!=', code.user_id).executeTakeFirst()
    if (taken) throw conflict('email_exists', 'Another account already uses that email address.')
    await tx.updateTable('users').set({ email: updated.new_email, email_confirmed_at: sql`now()`, updated_at: sql`now()` }).where('id', '=', code.user_id).execute()
    await tx.deleteFrom('email_changes').where('user_id', '=', code.user_id).execute()
    return { status: 'changed', email: updated.new_email }
  })
}

export const getUser = (db: Queryable, userId: string) => publicUser(db, userId)

// ---------------------------------------------------------------------------------------------
// Google

export interface GoogleProfile {
  sub: string
  email: string
  emailVerified: boolean
}

/**
 * Finds or creates the account for a verified Google identity and returns a short-lived code the
 * app exchanges for a session (tokens never appear in redirect URLs).
 */
export async function completeGoogleSignIn(deps: AuthDeps, profile: GoogleProfile): Promise<string> {
  if (!profile.emailVerified) throw forbidden('google_email_unverified', 'Your Google account email is not verified.')
  const email = normalizeEmail(profile.email)
  return deps.db.transaction().execute(async tx => {
    const linked = await tx.selectFrom('identities').select('user_id').where('provider', '=', 'google').where('provider_user_id', '=', profile.sub).executeTakeFirst()
    let userId = linked?.user_id
    if (!userId) {
      const existing = await tx.selectFrom('users').select(['id', 'email_confirmed_at']).where('email', '=', email).forUpdate().executeTakeFirst()
      if (existing) {
        userId = existing.id
        if (!existing.email_confirmed_at) {
          // Someone else may have registered this address without proving it; Google now proves
          // it, so drop the unverified password before linking.
          await tx.updateTable('users').set({ password_hash: null, email_confirmed_at: sql`now()`, updated_at: sql`now()` }).where('id', '=', userId).execute()
          await revokeOtherSessions(tx, userId)
        }
      } else {
        userId = (await tx.insertInto('users').values({ email, email_confirmed_at: sql<Date>`now()` }).returning('id').executeTakeFirstOrThrow()).id
      }
      await tx.insertInto('identities').values({ provider: 'google', provider_user_id: profile.sub, user_id: userId, email }).execute()
    }
    const user = await tx.selectFrom('users').select('banned_until').where('id', '=', userId).executeTakeFirstOrThrow()
    if (user.banned_until && user.banned_until > new Date()) throw forbidden('user_banned', 'This account is suspended.')
    return createCode(tx, 'oauth_exchange', userId)
  })
}

export async function exchangeCode(deps: AuthDeps, code: string, userAgent?: string) {
  return deps.db.transaction().execute(async tx => {
    const row = await consumeCode(tx, 'oauth_exchange', code)
    if (!row?.user_id) throw linkExpired()
    return startSession(deps, tx, row.user_id, userAgent)
  })
}

export async function saveOAuthState(db: Queryable, data: Record<string, unknown>) {
  return createCode(db, 'oauth_state', null, data)
}

export async function takeOAuthState(db: Queryable, state: string) {
  return (await consumeCode(db, 'oauth_state', state))?.data ?? null
}

/** Deletes expired or used codes and long-dead sessions. Run periodically. */
export async function pruneAuth(db: Queryable) {
  await db.deleteFrom('auth_codes').where(eb => eb.or([eb('expires_at', '<', sql<Date>`now() - interval '1 day'`), eb('used_at', '<', sql<Date>`now() - interval '1 day'`)])).execute()
  await db.deleteFrom('sessions').where(eb => eb.or([eb('expires_at', '<', sql<Date>`now() - interval '7 days'`), eb('revoked_at', '<', sql<Date>`now() - interval '7 days'`)])).execute()
  await db.deleteFrom('email_changes').where('expires_at', '<', sql<Date>`now()`).execute()
}
