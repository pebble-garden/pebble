import { z, type ZodType } from 'zod'
import { apiUrl, isNative } from '../platform/native'
import { endSession, rememberSessionToken, sessionState, sessionToken } from './session-store'

/**
 * Why an API request failed.
 *
 * - `status`: the HTTP status, or 0 when the request got no answer.
 * - `code`: the API's code for the failure. Every route can answer `unauthenticated` (401),
 *   `origin_not_allowed` (403), `not_found` (404), `payload_too_large` (413), `rate_limited` (429)
 *   and `internal_error` (500). A route that checks its input answers `invalid_json` or
 *   `invalid_request` (400). A route's own codes are in its handler. Routes under `/api/auth`
 *   answer Better Auth's upper-case codes instead (`INVALID_EMAIL_OR_PASSWORD`, `RATE_LIMITED`, …).
 *   Three codes are made here: `network` (no answer), `invalid_response` (an answer that is not in
 *   the API's format or does not fit the schema) and `session_changed` (see `expectedUserId`).
 * - `message`: the API's message. On feature routes it is written to be shown to the user.
 * - `details`: what the API attached to the failure, if anything. For a body or query that failed
 *   the route's check (`invalid_request`) it lists the fields: `{ path, message }[]`.
 * - `retryAfterSeconds`: how long to wait, from `Retry-After`. A 429 always has it.
 */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

type RequestOptions = {
  /** POST when there is a `body`, GET when there is none. */
  method?: string
  /** A `Blob`, `File` or `FormData` is sent as it is. Anything else is sent as JSON. */
  body?: unknown
  signal?: AbortSignal
  /**
   * The user this request is made for. Work that outlives a screen (a queued save, a device
   * registration) passes it so that nothing is sent once another account, or nobody, is signed in.
   */
  expectedUserId?: string
}

const UNAVAILABLE = 'This service is unavailable. Try again.'
const UNEXPECTED = 'Received an unexpected response. Try again.'

const FailureSchema = z.object({ code: z.string().default('unknown'), message: z.string(), details: z.unknown().optional() })
// The two answers to a request that needs a session and has none: a feature route's and Better Auth's.
const SESSION_ENDED = new Set(['unauthenticated', 'UNAUTHORIZED'])

// An empty body reads as `null`. `undefined` stands for a body that is not JSON.
function parseBody(text: string): unknown {
  if (!text) return null
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

function retryAfter(response: Response) {
  const header = response.headers.get('Retry-After')
  const seconds = header ? Number(header) : NaN
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : undefined
}

/**
 * Every call to this app's API goes through here. It attaches the session (the cookie in a
 * browser, `Authorization: Bearer` in the native app), so callers pass no token and set no header.
 *
 *     authorizedRequest('/api/account', AccountSchema)                                 // GET; the answer is checked against the schema
 *     authorizedRequest('/api/account', AccountSchema, { method: 'PUT', body: draft }) // JSON body; POST unless `method` says otherwise
 *     authorizedRequest('/api/blocks/' + id, z.null(), { method: 'DELETE' })           // an empty answer (204) is `null`
 *     authorizedRequest('/api/photos', PhotoSchema, { method: 'PUT', body: file })     // a File, Blob or FormData goes as it is
 *     authorizedRequest('/api/photos/' + id, 'blob', { signal })                       // 'blob' instead of a schema: the answer's bytes
 *
 * A failure rejects with `ApiRequestError`; branch on its `code`. A cancelled `signal` rejects
 * with the abort reason instead. A 401 that says the session is gone signs the app out here:
 * the session state clears, the signed-in routes redirect to the sign-in screen, and the caller
 * only has to let its own request fail.
 */
export function authorizedRequest(url: string, schema: 'blob', options?: RequestOptions): Promise<Blob>
export function authorizedRequest<T>(url: string, schema: ZodType<T>, options?: RequestOptions): Promise<T>
export async function authorizedRequest<T>(url: string, schema: ZodType<T> | 'blob', options: RequestOptions = {}): Promise<T | Blob> {
  const { body, signal } = options
  const { session } = sessionState()
  if (options.expectedUserId !== undefined && session?.user.id !== options.expectedUserId) {
    throw new ApiRequestError('The account session has changed. Please try again.', 0, 'session_changed')
  }
  const native = isNative()
  const held = () => (native ? sessionToken() : null)
  const token = held()
  const raw = body instanceof Blob || body instanceof FormData
  const request: RequestInit = {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    signal,
    // A browser sends the session cookie to its own origin. The native app calls the API on
    // another origin, where cookies do not apply, and is identified by its token alone.
    credentials: native ? 'omit' : 'same-origin',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  }
  // Checked last: preparing the request may have run the caller's code.
  if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError')
  const read = async <R>(part: () => Promise<R>) => {
    try { return await part() } catch (failure) {
      throw signal?.aborted ? failure : new ApiRequestError(UNAVAILABLE, 0, 'network')
    }
  }
  const response = await read(() => fetch(apiUrl(url), request))
  // An answer that starts or replaces a session carries the new token. It is kept unless the
  // credential this request was sent with has been replaced or forgotten in the meantime.
  const issued = native ? response.headers.get('set-auth-token') : null
  if (issued && held() === token) rememberSessionToken(issued)

  if (!response.ok) {
    // Feature routes answer `{ error: { code, message, details? } }`, Better Auth `{ code?, message }`.
    const answer = parseBody(await read(() => response.text()))
    const failure = FailureSchema.safeParse(answer && typeof answer === 'object' && 'error' in answer ? answer.error : answer)
    const error = failure.success
      ? new ApiRequestError(failure.data.message, response.status, failure.data.code, failure.data.details, retryAfter(response))
      : new ApiRequestError(UNAVAILABLE, response.status, 'invalid_response', undefined, retryAfter(response))
    // Only the session this request was sent under ends: an answer that arrives after a new
    // sign-in must not undo it.
    if (response.status === 401 && SESSION_ENDED.has(error.code) && sessionState().session === session && held() === token) endSession()
    throw error
  }
  if (schema === 'blob') return read(() => response.blob())
  const data = parseBody(await read(() => response.text()))
  const parsed = data === undefined ? undefined : schema.safeParse(data)
  if (!parsed?.success) throw new ApiRequestError(UNEXPECTED, response.status, 'invalid_response')
  return parsed.data
}
