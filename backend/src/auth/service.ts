import { and, eq, gt, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import type { Db, Queryable } from '../db/index.js'
import type { Env } from '../env.js'
import { ApiError, badRequest, conflict, forbidden, unauthorized } from '../http/errors.js'
import { hit } from '../http/rate-limit.js'
import type { Mailer } from '../mail/mailer.js'
import * as templates from '../mail/templates.js'
import { randomToken, sha256, sixDigitCode } from './crypto.js'
import { burnPasswordCheck, hashPassword, needsRehash, verifyPassword } from './passwords.js'
import { authCodes, emailChanges, identities, refreshTokens, sessions, users, type AuthCodePurpose } from './schema.js'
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

/** The single row a query must return. */
function one<T>(rows: T[]): T {
  const row = rows[0]
  if (row === undefined) throw new Error('Expected a row.')
  return row
}

const sessionExpiry = sql<Date>`now() + make_interval(days => ${SESSION_IDLE_DAYS})`

// ---------------------------------------------------------------------------------------------
// One-time codes

async function createCode(db: Queryable, purpose: AuthCodePurpose, userId: string | null, data: Record<string, unknown> = {}, secret = randomToken()) {
  await db.insert(authCodes).values({
    tokenHash: sha256(secret),
    purpose,
    userId,
    data,
    expiresAt: new Date(Date.now() + lifetimes[purpose] * 1000),
  })
  return secret
}

/** Marks an unused, unexpired code as used and returns it, or null. */
async function consumeCode(db: Queryable, purpose: AuthCodePurpose, secret: string, userId?: string) {
  const [code] = await db.update(authCodes)
    .set({ usedAt: sql`now()` })
    .where(and(
      eq(authCodes.tokenHash, sha256(secret)),
      eq(authCodes.purpose, purpose),
      isNull(authCodes.usedAt),
      gt(authCodes.expiresAt, sql`now()`),
      userId ? eq(authCodes.userId, userId) : undefined,
    ))
    .returning({ userId: authCodes.userId, data: authCodes.data })
  return code ?? null
}

/** Invalidates earlier unused codes of one purpose, so only the newest emailed link works. */
async function retireCodes(db: Queryable, userId: string, purposes: AuthCodePurpose[]) {
  await db.update(authCodes).set({ usedAt: sql`now()` })
    .where(and(eq(authCodes.userId, userId), inArray(authCodes.purpose, purposes), isNull(authCodes.usedAt)))
}

// ---------------------------------------------------------------------------------------------
// Sessions

async function publicUser(db: Queryable, userId: string): Promise<PublicUser> {
  const user = one(await db.select().from(users).where(eq(users.id, userId)))
  const linked = await db.select({ provider: identities.provider }).from(identities).where(eq(identities.userId, userId))
  return {
    id: user.id,
    email: user.email,
    emailConfirmed: user.emailConfirmedAt !== null,
    hasPassword: user.passwordHash !== null,
    providers: [...(user.passwordHash ? ['email' as const] : []), ...linked.map(identity => identity.provider)],
    createdAt: user.createdAt.toISOString(),
  }
}

async function issueRefreshToken(db: Queryable, sessionId: string) {
  const token = randomToken()
  await db.insert(refreshTokens).values({ tokenHash: sha256(token), sessionId })
  return token
}

export async function startSession(deps: AuthDeps, db: Queryable, userId: string, userAgent: string | undefined): Promise<SessionResponse> {
  const session = one(await db.insert(sessions).values({
    userId,
    expiresAt: sessionExpiry,
    userAgent: userAgent?.slice(0, 400) ?? null,
  }).returning({ id: sessions.id }))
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
  const rows = await db.select({ id: sessions.id }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(
      eq(sessions.id, sessionId),
      eq(sessions.userId, userId),
      isNull(sessions.revokedAt),
      gt(sessions.expiresAt, sql`now()`),
      or(isNull(users.bannedUntil), lte(users.bannedUntil, sql`now()`)),
    ))
  return rows.length > 0
}

export async function refresh(deps: AuthDeps, token: string): Promise<SessionResponse> {
  const result = await deps.db.transaction(async (tx): Promise<SessionResponse | 'reused'> => {
    const [row] = await tx.select({
      tokenHash: refreshTokens.tokenHash,
      usedAt: refreshTokens.usedAt,
      sessionId: sessions.id,
      userId: sessions.userId,
      revokedAt: sessions.revokedAt,
      expiresAt: sessions.expiresAt,
    }).from(refreshTokens).innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
      .where(eq(refreshTokens.tokenHash, sha256(token)))
      .for('update')
    const invalid = unauthorized('invalid_refresh_token', 'Your session has ended. Sign in again.')
    if (!row || row.revokedAt || row.expiresAt <= new Date()) throw invalid
    if (!(await sessionIsActive(tx, row.userId, row.sessionId))) throw invalid
    if (row.usedAt) {
      const age = (Date.now() - row.usedAt.getTime()) / 1000
      if (age > REFRESH_REUSE_GRACE_SECONDS) {
        // A stolen token is being replayed: end the whole session. Return instead of throwing so
        // the revocation commits.
        await tx.update(sessions).set({ revokedAt: sql`now()` }).where(eq(sessions.id, row.sessionId))
        return 'reused'
      }
    } else {
      await tx.update(refreshTokens).set({ usedAt: sql`now()` }).where(eq(refreshTokens.tokenHash, row.tokenHash))
    }
    await tx.update(sessions).set({ lastRefreshedAt: sql`now()`, expiresAt: sessionExpiry }).where(eq(sessions.id, row.sessionId))
    return sessionResponse(deps, tx, row.userId, row.sessionId, await issueRefreshToken(tx, row.sessionId))
  })
  if (result === 'reused') throw unauthorized('invalid_refresh_token', 'Your session has ended. Sign in again.')
  return result
}

export async function signOut(db: Queryable, sessionId: string) {
  await db.update(sessions).set({ revokedAt: sql`now()` }).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
}

async function revokeOtherSessions(db: Queryable, userId: string, keepSessionId?: string) {
  await db.update(sessions).set({ revokedAt: sql`now()` })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keepSessionId ? ne(sessions.id, keepSessionId) : undefined))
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
  await deps.db.transaction(async tx => {
    const [existing] = await tx.select({ id: users.id, emailConfirmedAt: users.emailConfirmedAt }).from(users).where(eq(users.email, email)).for('update')
    if (existing?.emailConfirmedAt) {
      if (await throttleMail(tx, email)) await deps.mailer.send(templates.signUpAttemptOnExistingAccount(email, appLink(deps.env, '/login', {})))
      return
    }
    if (existing) await tx.update(users).set({ passwordHash, updatedAt: sql`now()` }).where(eq(users.id, existing.id))
    const userId = existing?.id ?? one(await tx.insert(users).values({ email, passwordHash }).returning({ id: users.id })).id
    await sendConfirmation(deps, tx, userId, email)
  })
}

export async function resendConfirmation(deps: AuthDeps, rawEmail: string) {
  const email = normalizeEmail(rawEmail)
  const [user] = await deps.db.select({ id: users.id, emailConfirmedAt: users.emailConfirmedAt }).from(users).where(eq(users.email, email))
  if (user && !user.emailConfirmedAt) await sendConfirmation(deps, deps.db, user.id, email)
}

export async function confirmEmail(deps: AuthDeps, token: string, userAgent?: string) {
  return deps.db.transaction(async tx => {
    const code = await consumeCode(tx, 'confirm_email', token)
    if (!code?.userId) throw linkExpired()
    await tx.update(users).set({ emailConfirmedAt: sql`coalesce(${users.emailConfirmedAt}, now())`, updatedAt: sql`now()` }).where(eq(users.id, code.userId))
    return startSession(deps, tx, code.userId, userAgent)
  })
}

export async function signIn(deps: AuthDeps, rawEmail: string, password: string, userAgent?: string) {
  const email = normalizeEmail(rawEmail)
  const [user] = await deps.db.select().from(users).where(eq(users.email, email))
  const invalid = badRequest('invalid_credentials', 'Email or password is incorrect.')
  if (!user?.passwordHash) {
    await burnPasswordCheck(password)
    throw invalid
  }
  if (!(await verifyPassword(user.passwordHash, password))) throw invalid
  if (!user.emailConfirmedAt) throw forbidden('email_not_confirmed', 'Confirm your email address before signing in.')
  if (user.bannedUntil && user.bannedUntil > new Date()) throw forbidden('user_banned', 'This account is suspended.')
  const rehashed = needsRehash(user.passwordHash) ? await hashPassword(password) : null
  return deps.db.transaction(async tx => {
    if (rehashed) await tx.update(users).set({ passwordHash: rehashed }).where(eq(users.id, user.id))
    return startSession(deps, tx, user.id, userAgent)
  })
}

export async function forgotPassword(deps: AuthDeps, rawEmail: string) {
  const email = normalizeEmail(rawEmail)
  const [user] = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, email))
  if (!user || !(await throttleMail(deps.db, email))) return
  await retireCodes(deps.db, user.id, ['reset_password'])
  const token = await createCode(deps.db, 'reset_password', user.id)
  await deps.mailer.send(templates.resetPassword(email, appLink(deps.env, '/auth/reset', { token })))
}

/** Sets a new password from an emailed reset link, ends every other session and signs in. */
export async function resetPassword(deps: AuthDeps, token: string, password: string, userAgent?: string) {
  const passwordHash = await hashPassword(password)
  return deps.db.transaction(async tx => {
    const code = await consumeCode(tx, 'reset_password', token)
    if (!code?.userId) throw linkExpired()
    // The link proves ownership of the address, so it also confirms an unconfirmed account.
    await tx.update(users).set({
      passwordHash,
      emailConfirmedAt: sql`coalesce(${users.emailConfirmedAt}, now())`,
      updatedAt: sql`now()`,
    }).where(eq(users.id, code.userId))
    await revokeOtherSessions(tx, code.userId)
    return startSession(deps, tx, code.userId, userAgent)
  })
}

/** Emails a six-digit code that authorizes one sensitive change from an older session. */
export async function sendReauthenticationCode(deps: AuthDeps, userId: string) {
  const user = one(await deps.db.select({ email: users.email }).from(users).where(eq(users.id, userId)))
  if (!(await throttleMail(deps.db, user.email))) throw new ApiError(429, 'rate_limited', 'A code was sent recently. Check your email or wait a minute.')
  await retireCodes(deps.db, userId, ['reauthenticate'])
  const code = sixDigitCode()
  await createCode(deps.db, 'reauthenticate', userId, {}, code)
  await deps.mailer.send(templates.reauthenticationCode(user.email, code))
}

/** Changes the password. Needs a sign-in within RECENT_AUTH_HOURS, or an emailed code. */
export async function changePassword(deps: AuthDeps, userId: string, sessionId: string, password: string, code: string | undefined) {
  const user = one(await deps.db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)))
  if (user.passwordHash && (await verifyPassword(user.passwordHash, password))) {
    throw badRequest('same_password', 'Choose a password different from your current one.')
  }
  const passwordHash = await hashPassword(password)
  await deps.db.transaction(async tx => {
    const session = one(await tx.select({ authenticatedAt: sessions.authenticatedAt }).from(sessions).where(eq(sessions.id, sessionId)))
    const recent = Date.now() - session.authenticatedAt.getTime() < RECENT_AUTH_HOURS * HOUR * 1000
    if (code !== undefined) {
      await hit(tx, { name: 'auth.reauth-check', max: 5, windowSeconds: 600 }, userId)
      if (!(await consumeCode(tx, 'reauthenticate', code, userId))) {
        throw badRequest('reauthentication_not_valid', 'That code is incorrect or has expired.')
      }
    } else if (!recent) {
      throw unauthorized('reauthentication_needed', 'Enter the code we email you to confirm this change.')
    }
    await tx.update(users).set({ passwordHash, updatedAt: sql`now()` }).where(eq(users.id, userId))
    await tx.update(sessions).set({ authenticatedAt: sql`now()` }).where(eq(sessions.id, sessionId))
    await revokeOtherSessions(tx, userId, sessionId)
  })
}

/** Starts an email change; both the current and the new address receive a confirmation link. */
export async function requestEmailChange(deps: AuthDeps, userId: string, rawEmail: string) {
  const newEmail = normalizeEmail(rawEmail)
  await deps.db.transaction(async tx => {
    const user = one(await tx.select({ email: users.email }).from(users).where(eq(users.id, userId)).for('update'))
    if (user.email === newEmail) throw badRequest('same_email', 'That is already your email address.')
    const taken = await tx.select({ id: users.id }).from(users).where(eq(users.email, newEmail))
    if (taken.length) throw conflict('email_exists', 'Another account already uses that email address.')
    if (!(await throttleMail(tx, user.email))) throw new ApiError(429, 'rate_limited', 'An email was sent recently. Wait a minute and try again.')
    await tx.delete(emailChanges).where(eq(emailChanges.userId, userId))
    await retireCodes(tx, userId, ['email_change_old', 'email_change_new'])
    await tx.insert(emailChanges).values({
      userId,
      newEmail,
      expiresAt: new Date(Date.now() + lifetimes.email_change_new * 1000),
    })
    const oldToken = await createCode(tx, 'email_change_old', userId, { newEmail })
    const newToken = await createCode(tx, 'email_change_new', userId, { newEmail })
    await deps.mailer.send(templates.confirmEmailChange(user.email, appLink(deps.env, '/auth/email-change', { token: oldToken }), newEmail, 'old'))
    await deps.mailer.send(templates.confirmEmailChange(newEmail, appLink(deps.env, '/auth/email-change', { token: newToken }), newEmail, 'new'))
  })
}

/** Records one side's confirmation; the address changes once both sides have confirmed. */
export async function confirmEmailChange(deps: AuthDeps, token: string): Promise<{ status: 'pending' | 'changed', email: string }> {
  return deps.db.transaction(async tx => {
    const old = await consumeCode(tx, 'email_change_old', token)
    const code = old ?? (await consumeCode(tx, 'email_change_new', token))
    const userId = code?.userId
    if (!userId) throw linkExpired()
    const [change] = await tx.select().from(emailChanges).where(eq(emailChanges.userId, userId)).for('update')
    if (!change || change.expiresAt <= new Date() || change.newEmail !== code.data.newEmail) throw linkExpired()
    const updated = one(await tx.update(emailChanges)
      .set(old ? { oldConfirmedAt: sql`now()` } : { newConfirmedAt: sql`now()` })
      .where(eq(emailChanges.userId, userId))
      .returning())
    if (!updated.oldConfirmedAt || !updated.newConfirmedAt) return { status: 'pending', email: updated.newEmail }
    const taken = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, updated.newEmail), ne(users.id, userId)))
    if (taken.length) throw conflict('email_exists', 'Another account already uses that email address.')
    await tx.update(users).set({ email: updated.newEmail, emailConfirmedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(users.id, userId))
    await tx.delete(emailChanges).where(eq(emailChanges.userId, userId))
    return { status: 'changed', email: updated.newEmail }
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
  return deps.db.transaction(async tx => {
    const [linked] = await tx.select({ userId: identities.userId }).from(identities)
      .where(and(eq(identities.provider, 'google'), eq(identities.providerUserId, profile.sub)))
    let userId = linked?.userId
    if (!userId) {
      const [existing] = await tx.select({ id: users.id, emailConfirmedAt: users.emailConfirmedAt }).from(users).where(eq(users.email, email)).for('update')
      if (existing) {
        userId = existing.id
        if (!existing.emailConfirmedAt) {
          // Someone else may have registered this address without proving it; Google now proves
          // it, so drop the unverified password before linking.
          await tx.update(users).set({ passwordHash: null, emailConfirmedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(users.id, userId))
          await revokeOtherSessions(tx, userId)
        }
      } else {
        userId = one(await tx.insert(users).values({ email, emailConfirmedAt: sql`now()` }).returning({ id: users.id })).id
      }
      await tx.insert(identities).values({ provider: 'google', providerUserId: profile.sub, userId, email })
    }
    const user = one(await tx.select({ bannedUntil: users.bannedUntil }).from(users).where(eq(users.id, userId)))
    if (user.bannedUntil && user.bannedUntil > new Date()) throw forbidden('user_banned', 'This account is suspended.')
    return createCode(tx, 'oauth_exchange', userId)
  })
}

export async function exchangeCode(deps: AuthDeps, code: string, userAgent?: string) {
  return deps.db.transaction(async tx => {
    const row = await consumeCode(tx, 'oauth_exchange', code)
    if (!row?.userId) throw linkExpired()
    return startSession(deps, tx, row.userId, userAgent)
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
  await db.delete(authCodes).where(or(lt(authCodes.expiresAt, sql`now() - interval '1 day'`), lt(authCodes.usedAt, sql`now() - interval '1 day'`)))
  await db.delete(sessions).where(or(lt(sessions.expiresAt, sql`now() - interval '7 days'`), lt(sessions.revokedAt, sql`now() - interval '7 days'`)))
  await db.delete(emailChanges).where(lt(emailChanges.expiresAt, sql`now()`))
}
