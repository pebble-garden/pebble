import { createHash, randomBytes } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { GoogleProfile } from './service.js'

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))

export interface GoogleConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
}

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function authorizeUrl(config: GoogleConfig, state: string, challenge: string, nonce: string) {
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()
  return url.toString()
}

/** Exchanges an authorization code and verifies the returned ID token. */
export async function fetchGoogleProfile(config: GoogleConfig, code: string, verifier: string, nonce: string, fetchImpl = fetch): Promise<GoogleProfile> {
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Google token exchange failed (${response.status})`)
  const { id_token: idToken } = await response.json() as { id_token?: string }
  if (!idToken) throw new Error('Google returned no ID token')
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: config.clientId,
  })
  if (payload.nonce !== nonce || typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    throw new Error('Google ID token is missing required claims')
  }
  return { sub: payload.sub, email: payload.email, emailVerified: payload.email_verified === true }
}
