import { createHash } from 'node:crypto'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, createAuthMiddleware, getOAuthState, signInSocial } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { generateRandomString } from 'better-auth/crypto'
import { z } from 'zod'
import { BANNED, isBanned } from './auth.js'

/**
 * The URL schemes of the Android app, one per build flavour, named after its application id so
 * the two installed side by side never catch each other's sign-ins. Google sign-in returns only
 * to one of these.
 */
export const NATIVE_SCHEMES = ['garden.pebble.android', 'garden.pebble.android.dev'] as const

/** How long the app has to trade a code for its session. */
export const NATIVE_CODE_SECONDS = 60

/** Better Auth's code for a native sign-in code that is unknown, used, expired or traded with the wrong verifier. */
export const INVALID_CODE = { code: 'INVALID_CODE', message: 'This sign-in has already finished or has expired. Try again.' } as const

const IDENTIFIER = 'native-google:'
// The key under which a native flow's scheme and challenge ride Better Auth's OAuth state.
const STATE_KEY = 'pebbleNative'

// A base64url SHA-256, as RFC 7636 (PKCE, method S256) shapes a code challenge.
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')
const Challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const Verifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/)
const NativeFlow = z.object({ scheme: z.enum(NATIVE_SCHEMES), challenge: Challenge })

/** The app's return address: `<scheme>://google?…`. */
const returnTo = (scheme: string, query: Record<string, string>) => `${scheme}://google?${new URLSearchParams(query)}`

/**
 * Google sign-in for the Android app, on top of the web redirect flow and its OAuth client.
 *
 * 1. The app makes a random verifier, keeps it, and opens a Custom Tab at
 *    `GET /native/google?scheme=…&challenge=<sha256(verifier)>`. The flow starts in that browser,
 *    so Better Auth's state cookie lives there.
 * 2. Google returns to the usual callback, which signs in. For a native flow the browser is sent
 *    to `<scheme>://google?code=…` instead, without the session cookie: the code stands for the
 *    session, is single use and lives for a minute.
 * 3. The app posts the code with its verifier to `/native/google/exchange` and receives the
 *    session's bearer token in `set-auth-token`. Another app that catches the code cannot trade
 *    it without the verifier, and the browser never holds the session.
 *
 * A failed sign-in returns `<scheme>://google?error=<code>`.
 */
export const nativeGoogle = (): BetterAuthPlugin => ({
  id: 'pebble-native-google',
  endpoints: {
    nativeGoogleStart: createAuthEndpoint('/native/google', {
      method: 'GET',
      query: NativeFlow,
    }, async ctx => {
      // Both URLs only matter when the native return below is skipped; they are relative, so trusted.
      const { headers, response } = await signInSocial()({
        ...ctx,
        method: 'POST',
        body: { provider: 'google', callbackURL: '/login', errorCallbackURL: '/login', additionalData: { [STATE_KEY]: ctx.query } },
        asResponse: false,
        returnHeaders: true,
      })
      // Without an id token in the body, the answer is always Google's consent URL.
      if (!response.url) throw new APIError('INTERNAL_SERVER_ERROR')
      const redirect = new Headers(headers)
      redirect.set('Location', response.url)
      redirect.set('Cache-Control', 'no-store')
      return new Response(null, { status: 302, headers: redirect })
    }),

    nativeGoogleExchange: createAuthEndpoint('/native/google/exchange', {
      method: 'POST',
      body: z.object({ code: z.string().min(1).max(128), verifier: Verifier }),
    }, async ctx => {
      const { internalAdapter } = ctx.context
      // Consumed before it is checked: a code is spent by its first use, whatever the outcome.
      const row = await internalAdapter.consumeVerificationValue(IDENTIFIER + ctx.body.code)
      if (!row || row.expiresAt < new Date()) throw new APIError('BAD_REQUEST', INVALID_CODE)
      const { token, challenge } = z.object({ token: z.string(), challenge: z.string() }).parse(JSON.parse(row.value))
      if (challengeOf(ctx.body.verifier) !== challenge) throw new APIError('BAD_REQUEST', INVALID_CODE)

      // The code stands for one session: once that session has ended, so has the code.
      const found = await internalAdapter.findSession(token)
      if (!found || found.session.expiresAt < new Date()) throw new APIError('BAD_REQUEST', INVALID_CODE)
      if (isBanned((found.user as { bannedUntil?: Date | null }).bannedUntil)) throw new APIError('FORBIDDEN', BANNED)
      // The bearer plugin turns the session cookie set here into the `set-auth-token` header.
      await setSessionCookie(ctx, found)
      return ctx.json({ user: { id: found.user.id, email: found.user.email } })
    }),
  },
  hooks: {
    after: [{
      matcher: ctx => ctx.path === '/callback/:id',
      handler: createAuthMiddleware(async ctx => {
        const flow = NativeFlow.safeParse((await getOAuthState())?.[STATE_KEY])
        const headers = ctx.context.responseHeaders
        if (!flow.success || !headers?.has('location')) return
        const { scheme, challenge } = flow.data

        const session = ctx.context.newSession
        if (!session) {
          const failed = new URL(headers.get('location')!, ctx.context.baseURL).searchParams.get('error') ?? 'unknown'
          headers.set('location', returnTo(scheme, { error: failed }))
          return
        }
        const code = generateRandomString(32)
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: IDENTIFIER + code,
          value: JSON.stringify({ token: session.session.token, challenge }),
          expiresAt: new Date(Date.now() + NATIVE_CODE_SECONDS * 1000),
        })
        // The session belongs to the app: the browser does not keep its cookie.
        const { sessionToken, sessionData, dontRememberToken } = ctx.context.authCookies
        const sessionCookies = new Set([sessionToken.name, sessionData.name, dontRememberToken.name])
        const kept = headers.getSetCookie().filter(cookie => !sessionCookies.has(cookie.slice(0, cookie.indexOf('='))))
        headers.delete('set-cookie')
        for (const cookie of kept) headers.append('set-cookie', cookie)
        headers.set('location', returnTo(scheme, { code }))
      }),
    }],
  },
})
