/**
 * The signed-in account as `GET /api/auth/get-session` last described it. `access_token` repeats
 * the user's id and is no credential. The feature clients that take a `token` argument key their
 * work on it and send it as a bearer value, which the API ignores: it authenticates a browser's
 * request by the session cookie.
 */
export type Session = { user: { id: string; email: string }; access_token: string }

type State = { session: Session | null; ready: boolean }

const TOKEN_KEY = 'pebble.session.token'
const CHANGED_KEY = 'pebble.session.changed'

// `ready` turns true with the first answer about the session and stays true.
let state: State = { session: null, ready: false }
const listeners = new Set<() => void>()

export const sessionState = () => state

export function subscribeSession(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const same = (a: Session | null, b: Session | null) =>
  a === b || (!!a && !!b && a.access_token === b.access_token && a.user.id === b.user.id && a.user.email === b.user.email)

/**
 * Records an answer about the session. A change after the first answer is announced to this
 * browser's other tabs, unless the answer was itself asked for because one of them announced.
 */
export function setSession(session: Session | null, announce = true) {
  const changed = !same(state.session, session)
  if (state.ready && !changed) return
  const tell = announce && state.ready
  state = { session: changed ? session : state.session, ready: true }
  for (const listener of [...listeners]) listener()
  // A storage event only reaches the other tabs, and only when the value differs from the last one.
  if (tell) write(CHANGED_KEY, `${Date.now()}-${Math.random()}`)
}

/** Forgets the session on this device: the stored token and the signed-in state. */
export function endSession() {
  write(TOKEN_KEY, null)
  setSession(null)
}

/** Calls `listener` when another tab of this browser signs in, signs out or changes account. */
export function onSessionChangedElsewhere(listener: () => void) {
  const heard = (event: StorageEvent) => { if (event.key === CHANGED_KEY) listener() }
  window.addEventListener('storage', heard)
  return () => window.removeEventListener('storage', heard)
}

/**
 * The native app's credential, sent as `Authorization: Bearer`. A browser never has one: its
 * session is an HttpOnly cookie. The WebView's storage is private to the app, and the token must
 * be readable before the first request, so it lives in localStorage.
 */
export function sessionToken() {
  try { return localStorage.getItem(TOKEN_KEY) } catch { return null }
}

export function rememberSessionToken(token: string) {
  write(TOKEN_KEY, token)
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* Storage is unavailable: nothing is kept or announced. */ }
}
