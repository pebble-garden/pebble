import { z } from 'zod'
import { isNative } from '../platform/native'
import { ApiRequestError, authorizedRequest } from './authorizedRequest'
import { openGoogleSignIn, readGoogleReturn } from './native-google'
import { endSession, sessionState, setSession } from './session-store'

// The one place that calls /api/auth (Better Auth). Every exported action rejects with an
// `ApiRequestError` that keeps Better Auth's `code` and whose `message` is ready to show.

const SessionAnswer = z.object({ user: z.object({ id: z.string(), email: z.string() }) }).nullable()
const unread = z.unknown()

const post = (path: string, body: unknown = {}) => authorizedRequest(`/api/auth${path}`, unread, { body })

const COPY: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Could not sign in. Check your email and password.',
  EMAIL_NOT_VERIFIED: 'Confirm your email before signing in. The link is in your inbox.',
  USER_BANNED: 'This account is suspended.',
  INVALID_TOKEN: 'This link was already used or has expired.',
  TOKEN_EXPIRED: 'This link was already used or has expired.',
  USER_NOT_FOUND: 'This link was already used or has expired.',
  INVALID_USER: 'This link belongs to another account. Sign out, then open it again.',
  INVALID_PASSWORD: 'Your current password is not correct.',
  CREDENTIAL_ACCOUNT_NOT_FOUND: 'This account has no password yet. Use the reset link to set one.',
  PASSWORD_TOO_SHORT: 'Use 8–128 characters for your password.',
  PASSWORD_TOO_LONG: 'Use 8–128 characters for your password.',
  session_not_kept: 'You signed in, but this browser did not keep the session. Allow cookies for Pebble and try again.',
  network: 'Could not reach Pebble. Check your connection and try again.',
}

function waitFor(seconds: number) {
  if (seconds < 60) return seconds === 1 ? '1 second' : `${seconds} seconds`
  const minutes = Math.ceil(seconds / 60)
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

function copyFor(failure: ApiRequestError, fallback: string) {
  if (failure.status !== 429) return COPY[failure.code] ?? fallback
  return failure.retryAfterSeconds === undefined
    ? 'Too many attempts. Wait a few minutes and try again.'
    : `Too many attempts. Try again in ${waitFor(failure.retryAfterSeconds)}.`
}

// Runs an action and puts what the user should read into its failure. `fallback` names what failed.
async function explained<T>(fallback: string, action: () => Promise<T>) {
  try {
    return await action()
  } catch (failure) {
    if (!(failure instanceof ApiRequestError)) throw failure
    throw new ApiRequestError(copyFor(failure, fallback), failure.status, failure.code, failure.details, failure.retryAfterSeconds)
  }
}

/** Better Auth's code for a failed action of this module, or `''` for any other failure. */
export const authErrorCode = (failure: unknown) => (failure instanceof ApiRequestError ? failure.code : '')

async function readSession(announce: boolean) {
  try {
    const found = await authorizedRequest('/api/auth/get-session', SessionAnswer)
    setSession(found && { user: { id: found.user.id, email: found.user.email } }, announce)
  } catch (failure) {
    if (authErrorCode(failure) !== 'USER_BANNED') throw failure
    // While a suspended account's session is attached, every auth route answers 403, sign-in for
    // another account included. Dropping it leaves the device free to sign in.
    await post('/sign-out').catch(() => undefined)
    endSession()
  }
}

let lastCheck: Promise<void> = Promise.resolve()

/**
 * Asks the API who is signed in and records the answer. The API extends a session's 30 days only
 * here, so the app asks when it starts and whenever it comes back to the foreground. Checks run
 * one after another: each caller's answer is no older than its call. A check made because another
 * tab announced a change passes `announce` false, so the tabs do not answer each other in turn.
 */
export function refreshSession(announce = true) {
  const read = () => readSession(announce)
  lastCheck = lastCheck.then(read, read)
  return lastCheck
}

// After a change that already took effect, a failed check must not make the change look failed.
const recheck = () => refreshSession().catch(() => undefined)

/** Always answers the same way, whether or not the address has an account. The address gets a confirmation link. */
export function signUp(email: string, password: string) {
  return explained('Could not create your account. Check your email and password, or try signing in.', async () => {
    await post('/sign-up/email', { name: '', email, password })
  })
}

export function signIn(email: string, password: string) {
  return explained('Could not sign in. Try again.', async () => {
    await post('/sign-in/email', { email, password })
    await refreshSession()
    // The API accepted the password, yet the next request carried no session: the cookie was refused.
    if (!sessionState().session) throw new ApiRequestError('', 0, 'session_not_kept')
  })
}

let googleOffered: boolean | undefined

/** Whether "Continue with Google" can be offered. */
export async function googleAvailable() {
  googleOffered ??= (await authorizedRequest('/api/auth/providers', z.object({ google: z.boolean() }))).google
  return googleOffered
}

/**
 * Leaves for Google's consent page. In a browser, Google returns to `returnTo` signed in, or to
 * `/login?error=<code>`. The native app opens a Custom Tab instead and hears back through
 * `finishGoogleSignIn`.
 */
export function signInWithGoogle(returnTo: string) {
  return explained('Google sign-in is unavailable.', async () => {
    if (isNative()) return openGoogleSignIn(returnTo)
    const { url } = await authorizedRequest('/api/auth/sign-in/social', z.object({ url: z.string() }), { body: { provider: 'google', callbackURL: returnTo } })
    window.location.assign(url)
  })
}

/**
 * Finishes a Google sign-in in the native app from the address the app was opened with. Resolves
 * to the page to open, signed in, or to `null` when the address is not a Google sign-in. Rejects
 * with the reason as its `code`: Better Auth's from the browser, `INVALID_CODE` for a code that was
 * used, expired or does not belong to this sign-in, or any code of `authorizedRequest`.
 */
export async function finishGoogleSignIn(url: string) {
  const returned = await readGoogleReturn(url)
  if (!returned) return null
  const { code, error, verifier, returnTo } = returned
  if (error) throw new ApiRequestError('', 0, error)
  if (!code || !verifier) throw new ApiRequestError('', 0, 'INVALID_CODE')
  await post('/native/google/exchange', { code, verifier })
  await refreshSession()
  return returnTo
}

/** Always answers the same way. An address that is waiting for confirmation gets a new link. */
export function resendConfirmation(email: string) {
  return explained('Could not send a new link. Wait and try again.', async () => {
    await post('/send-verification-email', { email })
  })
}

/** Always answers the same way. An address that has an account gets a reset link. */
export function requestPasswordReset(email: string) {
  return explained('Could not send recovery email. Wait and try again.', async () => {
    await post('/request-password-reset', { email })
  })
}

/** Sets the password with the token of a reset link. Every session of the account ends and none starts. */
export function resetPassword(token: string, newPassword: string) {
  return explained('Could not update your password. Request a new recovery link and try again.', async () => {
    await post('/reset-password', { token, newPassword })
    await recheck()
  })
}

/**
 * Follows a mailed link: account confirmation, or either step of an email change. Resolves to
 * whether this device is signed in afterwards; the first use of a confirmation link signs in.
 */
export function followEmailLink(token: string) {
  return explained('This link could not be verified. Try again.', async () => {
    await authorizedRequest(`/api/auth/verify-email?${new URLSearchParams({ token })}`, unread)
    await recheck()
    return sessionState().session !== null
  })
}

/** The ways this account can sign in: `credential` (a password) and `google`. */
export function signInMethods() {
  return explained('Sign-in methods could not be loaded.', async () => {
    const accounts = await authorizedRequest('/api/auth/list-accounts', z.array(z.object({ providerId: z.string() })))
    return [...new Set(accounts.map(account => account.providerId))]
  })
}

/** Signs every other device out; this one continues with a new session. */
export function changePassword(currentPassword: string, newPassword: string) {
  return explained('Could not update your password. Try again.', async () => {
    await post('/change-password', { currentPassword, newPassword, revokeOtherSessions: true })
    await recheck()
  })
}

/** Mails a link to the current address. Following it mails one to `newEmail`, and that one changes the email. */
export function changeEmail(newEmail: string) {
  return explained('Could not start the email change. Try again.', async () => {
    await post('/change-email', { newEmail })
  })
}

export function signOut() {
  return explained('Could not sign out. Try again.', async () => {
    try {
      await post('/sign-out')
    } catch (failure) {
      // Only the API can remove a browser's session cookie. The native app's token is forgotten below either way.
      if (!isNative()) throw failure
    }
    endSession()
  })
}
