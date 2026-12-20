import { isBanned, type Auth } from './auth.js'

/**
 * The session a request carries, in its cookie or as a bearer token. Reading it here never
 * extends it; that happens when the client fetches its own session from /api/auth/get-session.
 */
export async function readSession(auth: Auth, headers: Headers) {
  const found = await auth.api.getSession({ headers, query: { disableRefresh: true } })
  return found && { id: found.user.id, sessionId: found.session.id, banned: isBanned(found.user.bannedUntil) }
}
