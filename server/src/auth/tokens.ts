import { SignJWT, jwtVerify } from 'jose'

export const ACCESS_TOKEN_SECONDS = 15 * 60
const issuer = 'pebble'
const audience = 'pebble-api'

export interface AccessClaims {
  sub: string
  sid: string
}

const key = (secret: string) => new TextEncoder().encode(secret)

export function signAccessToken(secret: string, claims: AccessClaims) {
  return new SignJWT({ sid: claims.sid })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_SECONDS}s`)
    .sign(key(secret))
}

/** Returns the claims of a valid, unexpired access token, or null. */
export async function verifyAccessToken(secret: string, token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), { issuer, audience, algorithms: ['HS256'] })
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null
    return { sub: payload.sub, sid: payload.sid }
  } catch {
    return null
  }
}
