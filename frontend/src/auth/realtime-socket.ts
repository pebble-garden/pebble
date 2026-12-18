import { z } from 'zod'
import { apiUrl, isNative } from '../platform/native'
import { ApiRequestError } from './authorizedRequest'
import { endSession, sessionState, sessionToken } from './session-store'

const ServerMessage = z.object({ type: z.string(), code: z.string().optional() })

function parse(data: unknown): unknown {
  try { return JSON.parse(String(data)) } catch { return null }
}

/**
 * Opens the realtime socket at `/api/realtime` and resolves with it once the API has accepted the
 * session (`{ "type": "ready" }`). A browser is authenticated by the cookie on the opening
 * request. The native app has no cookie for the API's origin, so it sends its token as the first
 * message. From `ready` on the socket belongs to the caller, who attaches its listeners right
 * away: `{ "type": "event", "event": "changed" | "typing", … }` messages follow.
 *
 * Rejects with an `ApiRequestError` when the socket closes before `ready`. Its `code` is the
 * API's reason (`unauthenticated`, `auth_timeout`, `bad_message`) or `network`. Aborting
 * `signal` before `ready` closes the socket and rejects with the abort reason.
 *
 * The API also closes a socket whose session has ended since, with `unauthenticated`. Before
 * `ready` or after it, that refusal signs the app out here, as a 401 does: the caller only has
 * to stop using the socket when it closes.
 */
export function openRealtimeSocket(signal?: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const { session } = sessionState()
    const held = () => (isNative() ? sessionToken() : null)
    const token = held()
    if (signal?.aborted) return reject(new DOMException('Request cancelled', 'AbortError'))
    if (!session || (isNative() && !token)) return reject(new ApiRequestError('Sign in to continue.', 401, 'unauthenticated'))

    const url = new URL(apiUrl('/api/realtime'), window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    // Aborted once the promise has settled: `ready` arrived, or the socket closed without it.
    const opening = new AbortController()
    let refusal = ''
    signal?.addEventListener('abort', () => socket.close(), { signal: opening.signal })

    socket.addEventListener('open', () => {
      if (token) socket.send(JSON.stringify({ type: 'auth', token }))
    }, { once: true })
    socket.addEventListener('message', event => {
      const message = ServerMessage.safeParse(parse(event.data))
      if (!message.success) return
      if (message.data.type === 'error') refusal = message.data.code ?? ''
      if (message.data.type !== 'ready' || opening.signal.aborted) return
      opening.abort()
      resolve(socket)
    })
    socket.addEventListener('close', () => {
      // Only the session this socket was opened under ends, as with a 401.
      if (refusal === 'unauthenticated' && sessionState().session === session && held() === token) endSession()
      if (opening.signal.aborted) return
      opening.abort()
      reject(signal?.aborted ? signal.reason : new ApiRequestError('This service is unavailable. Try again.', refusal === 'unauthenticated' ? 401 : 0, refusal || 'network'))
    })
  })
}
