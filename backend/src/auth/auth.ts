import type { BetterAuthPlugin } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createEmailVerificationToken } from 'better-auth/api'
import { betterAuth } from 'better-auth/minimal'
import { bearer } from 'better-auth/plugins/bearer'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import type { Env } from '../env.js'
import { allowedOrigins } from '../http/origins.js'
import { take } from '../http/rate-limit.js'
import type { Mail, Mailer } from '../mail/mailer.js'
import * as templates from '../mail/templates.js'
import { hashPassword, verifyPassword } from './passwords.js'
import { accounts, sessions, users, verifications } from './schema.js'

const DAY = 24 * 60 * 60

/** Request header in which the mount passes Better Auth the client address the app worked out. */
export const CLIENT_IP_HEADER = 'x-pebble-client-ip'

/** Body of the 403 a banned user gets from every auth route. */
export const BANNED = { code: 'USER_BANNED', message: 'This account is suspended.' } as const

export const isBanned = (until: Date | null | undefined) => until != null && until > new Date()

/** The `updateTo` claim of a link token Better Auth has just signed: set when the link changes an email. */
const updateTo = (token: string) => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { updateTo?: string }).updateTo

export type Auth = ReturnType<typeof createAuth>

/**
 * Better Auth, mounted at /api/auth (see routes.ts). It owns accounts, passwords, sessions and
 * Google sign-in; this file is everything Pebble configures about it.
 */
export function createAuth({ env, db, mailer }: { env: Env, db: Db, mailer: Mailer }) {
  // Only the redirect flow is offered. Refusing id tokens posted by a client also makes the one
  // Better Auth stores with a Google account worthless to anyone who reads the database.
  const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, prompt: 'select_account' as const, disableIdTokenSignIn: true }
    : null

  /** A page of the web app; every emailed link lands there and the page calls the API. */
  const appLink = (path: string, query: Record<string, string> = {}) => {
    const url = new URL(path, env.APP_URL)
    url.search = new URLSearchParams(query).toString()
    return url.toString()
  }

  /**
   * Queues a mail. At most five an hour go to one address, whoever asks; the rest are dropped
   * silently, because an error would reveal that the address has an account. Delivery is not
   * awaited for the same reason: the response must not take longer when mail goes out.
   */
  async function send(mail: Mail) {
    if (await take(db, { name: 'auth.mail.address', max: 5, windowSeconds: 3600 }, mail.to.toLowerCase()) !== null) return
    void mailer.send(mail).catch(error => console.error(`[auth] could not send "${mail.subject}"`, error))
  }

  const sendConfirmation = (email: string, token: string) =>
    send(templates.confirmEmail(email, appLink('/auth/confirm', { token })))

  // A new session is refused to a banned user however they signed in. The user is read through
  // the context's adapter, which joins the transaction a sign-in may be running in.
  const bans: BetterAuthPlugin = {
    id: 'pebble-bans',
    init: context => ({
      options: {
        databaseHooks: {
          session: {
            create: {
              async before(session) {
                const user = await context.internalAdapter.findUserById(session.userId) as typeof users.$inferSelect | null
                if (isBanned(user?.bannedUntil)) throw new APIError('FORBIDDEN', BANNED)
              },
            },
          },
        },
      },
    }),
  }

  return betterAuth({
    appName: 'Pebble',
    // The API is served from the app's origin (nginx in production, the Vite proxy in development).
    baseURL: new URL(env.APP_URL).origin,
    basePath: '/api/auth',
    secret: env.AUTH_SECRET,
    trustedOrigins: [...allowedOrigins(env)],
    database: drizzleAdapter(db, { provider: 'pg', usePlural: true, transaction: true, schema: { users, sessions, accounts, verifications } }),
    advanced: {
      cookiePrefix: 'pebble',
      // Ids come from the columns' `gen_random_uuid()` default.
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // Better Auth relaxes both checks when NODE_ENV is "test"; the tests must see what production does.
      disableCSRFCheck: false,
      disableOriginCheck: false,
    },
    // The mount applies our Postgres-backed limits instead.
    rateLimit: { enabled: false },
    // Expiry slides: Better Auth extends it when the client fetches its session, at most once a day.
    session: { expiresIn: 30 * DAY },
    // Neither Google's access token nor a password-reset token is kept in a readable form.
    account: { encryptOAuthTokens: true },
    verification: { storeIdentifier: 'hashed' },
    user: {
      additionalFields: { bannedUntil: { type: 'date', required: false, input: false } },
      changeEmail: {
        enabled: true,
        // First step: the current address agrees. The second step goes through `sendVerificationEmail`.
        sendChangeEmailConfirmation: ({ user, newEmail, token }) =>
          send(templates.confirmEmailChange(user.email, appLink('/auth/email-change', { token, step: 'current' }), newEmail)),
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, token }) => send(templates.resetPassword(user.email, appLink('/auth/reset', { token }))),
      // Using a reset link proves the address is theirs, so it also confirms an unconfirmed account.
      onPasswordReset: async ({ user }) => {
        await db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id))
      },
      // The response to a repeated sign-up looks like a first one. The owner of the address hears
      // about it instead: a fresh link while the account is unconfirmed, a notice once it is.
      onExistingUserSignUp: async ({ user }) => {
        if (user.emailVerified) return send(templates.signUpAttemptOnExistingAccount(user.email, appLink('/login')))
        return sendConfirmation(user.email, await createEmailVerificationToken(env.AUTH_SECRET, user.email, undefined, DAY, { userId: user.id }))
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: DAY,
      sendVerificationEmail: ({ user, token }) => updateTo(token)
        ? send(templates.confirmNewEmail(user.email, appLink('/auth/email-change', { token, step: 'new' })))
        : sendConfirmation(user.email, token),
    },
    socialProviders: google ? { google } : undefined,
    // Where a failed Google sign-in lands, with `?error=<code>`.
    onAPIError: { errorURL: appLink('/login') },
    // Native clients send the token from the `set-auth-token` response header as a bearer token.
    plugins: [bearer({ requireSignature: true }), bans],
  })
}
