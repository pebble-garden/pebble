import { Hono } from 'hono'
import { z } from 'zod'
import {
  ChangePasswordRequest, EmailOnlyRequest, ExchangeRequest, RefreshRequest, ResetPasswordRequest,
  SignInRequest, SignUpRequest, TokenRequest,
} from '../../../shared/auth.js'
import type { AppEnv } from '../context.js'
import { badRequest, unavailable } from '../http/errors.js'
import { hit, type Limit } from '../http/rate-limit.js'
import { body, query } from '../http/validate.js'
import { authorizeUrl, fetchGoogleProfile, pkcePair, type GoogleConfig } from './google.js'
import { requireUser } from './middleware.js'
import * as auth from './service.js'

const limits = {
  credentials: { name: 'auth.credentials', max: 30, windowSeconds: 300 },
  credentialsPerEmail: { name: 'auth.credentials.email', max: 10, windowSeconds: 300 },
  refresh: { name: 'auth.refresh', max: 150, windowSeconds: 300 },
  verify: { name: 'auth.verify', max: 30, windowSeconds: 300 },
  mail: { name: 'auth.mail', max: 20, windowSeconds: 3600 },
} satisfies Record<string, Limit>

const OAuthStart = z.object({
  platform: z.enum(['web', 'android']).default('web'),
  returnTo: z.string().max(500),
})
const OAuthCallback = z.object({
  state: z.string().max(200),
  code: z.string().max(2000).optional(),
  error: z.string().max(200).optional(),
})

export function authRoutes() {
  const app = new Hono<AppEnv>()
  const limit = async (c: { var: AppEnv['Variables'] }, which: Limit, key = c.var.clientIp) => hit(c.var.deps.db, which, key)
  const ua = (c: { req: { header(name: string): string | undefined } }) => c.req.header('User-Agent')

  app.post('/signup', async c => {
    const input = await body(c, SignUpRequest)
    await limit(c, limits.credentials)
    await auth.signUp(c.var.deps, input.email, input.password)
    return c.json({ status: 'confirmation_sent' }, 202)
  })

  app.post('/confirm/resend', async c => {
    const input = await body(c, EmailOnlyRequest)
    await limit(c, limits.mail)
    await auth.resendConfirmation(c.var.deps, input.email)
    return c.json({ status: 'confirmation_sent' }, 202)
  })

  app.post('/confirm', async c => {
    const input = await body(c, TokenRequest)
    await limit(c, limits.verify)
    return c.json(await auth.confirmEmail(c.var.deps, input.token, ua(c)))
  })

  app.post('/signin', async c => {
    const input = await body(c, SignInRequest)
    await limit(c, limits.credentials)
    await limit(c, limits.credentialsPerEmail, auth.normalizeEmail(input.email))
    return c.json(await auth.signIn(c.var.deps, input.email, input.password, ua(c)))
  })

  app.post('/refresh', async c => {
    const input = await body(c, RefreshRequest)
    await limit(c, limits.refresh)
    return c.json(await auth.refresh(c.var.deps, input.refreshToken))
  })

  app.post('/password/forgot', async c => {
    const input = await body(c, EmailOnlyRequest)
    await limit(c, limits.mail)
    await auth.forgotPassword(c.var.deps, input.email)
    return c.json({ status: 'reset_sent' }, 202)
  })

  app.post('/password/reset', async c => {
    const input = await body(c, ResetPasswordRequest)
    await limit(c, limits.verify)
    return c.json(await auth.resetPassword(c.var.deps, input.token, input.password, ua(c)))
  })

  app.post('/email/confirm', async c => {
    const input = await body(c, TokenRequest)
    await limit(c, limits.verify)
    return c.json(await auth.confirmEmailChange(c.var.deps, input.token))
  })

  app.post('/exchange', async c => {
    const input = await body(c, ExchangeRequest)
    await limit(c, limits.verify)
    return c.json(await auth.exchangeCode(c.var.deps, input.code, ua(c)))
  })

  // --- Signed-in routes ------------------------------------------------------------------------

  app.get('/me', requireUser, async c => c.json(await auth.getUser(c.var.deps.db, c.var.user.id)))

  app.post('/signout', requireUser, async c => {
    await auth.signOut(c.var.deps.db, c.var.user.sessionId)
    return c.body(null, 204)
  })

  app.post('/reauthenticate', requireUser, async c => {
    await auth.sendReauthenticationCode(c.var.deps, c.var.user.id)
    return c.json({ status: 'code_sent' }, 202)
  })

  app.post('/password', requireUser, async c => {
    const input = await body(c, ChangePasswordRequest)
    await auth.changePassword(c.var.deps, c.var.user.id, c.var.user.sessionId, input.password, input.code)
    return c.body(null, 204)
  })

  app.post('/email', requireUser, async c => {
    const input = await body(c, EmailOnlyRequest)
    await auth.requestEmailChange(c.var.deps, c.var.user.id, input.email)
    return c.json({ status: 'confirmation_sent' }, 202)
  })

  // --- Google ----------------------------------------------------------------------------------

  const google = (c: { var: AppEnv['Variables'] }): GoogleConfig => {
    const { env } = c.var.deps
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw unavailable('google_unavailable', 'Google sign-in is not available right now.')
    return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: new URL('/api/auth/google/callback', env.API_URL).toString() }
  }

  /** Where the app may ask to be sent back after Google: its own origins or its URL scheme. */
  const allowedReturn = (c: { var: AppEnv['Variables'] }, returnTo: string, platform: 'web' | 'android') => {
    const { env } = c.var.deps
    let url: URL
    try { url = new URL(returnTo) } catch { return false }
    if (platform === 'android') return url.protocol === `${env.APP_SCHEME}:`
    const origins = new Set([new URL(env.APP_URL).origin, ...env.CORS_ORIGINS])
    return origins.has(url.origin)
  }

  app.get('/google/start', async c => {
    const input = query(c, OAuthStart)
    const config = google(c)
    if (!allowedReturn(c, input.returnTo, input.platform)) throw badRequest('invalid_return_url', 'That return address is not allowed.')
    await limit(c, limits.credentials)
    const { verifier, challenge } = pkcePair()
    const nonce = crypto.randomUUID()
    const state = await auth.saveOAuthState(c.var.deps.db, { verifier, nonce, returnTo: input.returnTo })
    return c.redirect(authorizeUrl(config, state, challenge, nonce), 302)
  })

  app.get('/google/callback', async c => {
    const input = query(c, OAuthCallback)
    const saved = await auth.takeOAuthState(c.var.deps.db, input.state)
    if (!saved || typeof saved.returnTo !== 'string') throw badRequest('link_expired', 'This sign-in attempt expired. Start again.')
    const back = (params: Record<string, string>) => {
      const url = new URL(saved.returnTo as string)
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
      return c.redirect(url.toString(), 302)
    }
    if (input.error || !input.code) return back({ error: input.error === 'access_denied' ? 'access_denied' : 'google_failed' })
    try {
      const profile = await fetchGoogleProfile(google(c), input.code, saved.verifier as string, saved.nonce as string)
      return back({ code: await auth.completeGoogleSignIn(c.var.deps, profile) })
    } catch (error) {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'google_failed'
      console.error('google sign-in failed', error)
      return back({ error: code })
    }
  })

  return app
}
