import { createPrivateKey, createSign, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import type { PushSender, SendResult } from './sender.js'

// Firebase Cloud Messaging through its HTTP v1 API. The server proves who it is with a service
// account: it signs a request for an access token, trades it at Google's token endpoint, and
// sends each notification with that token until it runs out.

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const ASSERTION_SECONDS = 3600
const REQUEST_TIMEOUT_MS = 10_000
// A new access token is fetched this long before the current one runs out.
const RENEW_EARLY_MS = 60_000
// The channel the Android app creates for its notifications.
const ANDROID_CHANNEL = 'default'

export interface ServiceAccount {
  projectId: string
  clientEmail: string
  privateKey: KeyObject
}

const KeyFileSchema = z.object({ project_id: z.string().min(1), client_email: z.string().min(1), private_key: z.string().min(1) })

/**
 * Reads the key file of a Firebase service account, as `FCM_SERVICE_ACCOUNT_JSON` holds it.
 * The error says what is expected and repeats nothing of the value.
 */
export function readServiceAccount(json: string): ServiceAccount {
  try {
    const file = KeyFileSchema.parse(JSON.parse(json))
    return { projectId: file.project_id, clientEmail: file.client_email, privateKey: createPrivateKey(file.private_key) }
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT_JSON must be the key file of a Firebase service account: JSON with project_id, client_email and private_key.')
  }
}

const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** The signed request for an access token that Google's service-account flow asks for. */
function assertion(account: ServiceAccount, issuedAt: number) {
  const claims = { iss: account.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: issuedAt, exp: issuedAt + ASSERTION_SECONDS }
  const unsigned = `${encoded({ alg: 'RS256', typ: 'JWT' })}.${encoded(claims)}`
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(account.privateKey, 'base64url')}`
}

const AccessTokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() })
const RefusalSchema = z.object({ error: z.string().max(100) })
const FailureSchema = z.object({
  error: z.object({
    status: z.string().optional(),
    message: z.string().optional(),
    details: z.array(z.object({ errorCode: z.string().optional() })).optional(),
  }),
})

/** Sends through the Firebase project the service account belongs to. */
export function fcmSender(account: ServiceAccount, network: typeof fetch = fetch, now: () => number = Date.now): PushSender & { verify(): Promise<void> } {
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`
  let access: { token: string, expiresAt: number } | null = null
  let renewal: Promise<string> | null = null

  async function renew() {
    const asked = now()
    const response = await network(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(account, Math.floor(asked / 1000)) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const answer: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const refusal = RefusalSchema.safeParse(answer)
      throw new Error(`Google refused the service account: ${refusal.success ? refusal.data.error : `HTTP ${response.status}`}`)
    }
    const granted = AccessTokenSchema.safeParse(answer)
    if (!granted.success) throw new Error('Google answered the service account without an access token')
    access = { token: granted.data.access_token, expiresAt: asked + granted.data.expires_in * 1000 - RENEW_EARLY_MS }
    return access.token
  }

  /** The current access token. Sends that need a new one at the same moment share one request. */
  function accessToken() {
    if (access && now() < access.expiresAt) return Promise.resolve(access.token)
    renewal ??= renew().finally(() => { renewal = null })
    return renewal
  }

  return {
    async verify() { await accessToken() },
    async send(token, message): Promise<SendResult> {
      const bearer = await accessToken()
      const response = await network(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${bearer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data: { kind: message.kind },
            android: { priority: 'HIGH', notification: { channel_id: ANDROID_CHANNEL } },
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.ok) {
        await response.body?.cancel()
        return { outcome: 'sent' }
      }
      const failure = FailureSchema.safeParse(await response.json().catch(() => null))
      const error: z.infer<typeof FailureSchema>['error'] = failure.success ? failure.data.error : {}
      const code = error.details?.find(detail => detail.errorCode)?.errorCode ?? error.status ?? 'unknown'
      if (response.status === 401) {
        if (access?.token === bearer) access = null
        throw new Error(`FCM refused the access token: ${code}`)
      }
      // A device is forgotten only when FCM says its token is dead, never over a fault of this
      // server's message or configuration.
      if (code === 'UNREGISTERED' || (response.status === 400 && /registration token/i.test(error.message ?? ''))) return { outcome: 'unregistered' }
      return { outcome: 'retry', reason: `FCM answered HTTP ${response.status} ${code}` }
    },
  }
}
