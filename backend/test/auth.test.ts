import { createHash } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { createEmailVerificationToken } from 'better-auth/api'
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requireUser } from '../src/auth/middleware.js'
import { accounts, sessions, users, verifications } from '../src/auth/schema.js'
import { deleteUser, pruneAuth } from '../src/auth/store.js'
import { inGoodStanding } from '../src/rules/discovery.js'
import { holds } from '../src/rules/sql.js'
import { createHarness, tokenFromMail } from './harness.js'

const h = createHarness()
const withGoogle = createHarness({ GOOGLE_CLIENT_ID: 'google-client', GOOGLE_CLIENT_SECRET: 'google-secret' })
const behindProxy = createHarness({ TRUST_PROXY_HOPS: '1' })

// All that features use from auth: a route behind `requireUser`.
h.app.all('/api/whoami', requireUser, c => c.json(c.var.user))

const password = 'correct horse battery'
const DAY = 24 * 60 * 60 * 1000
/** What a page of the web app sends along. */
const fromApp = { Origin: 'http://app.test' }
/** The Cookie header a browser would send after receiving `response`. */
const cookieOf = (response: { headers: Headers }) => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')

const signUp = (email: string, pw = password) => h.request('POST', '/api/auth/sign-up/email', { body: { name: '', email, password: pw } })
const signIn = (email: string, pw = password) => h.request('POST', '/api/auth/sign-in/email', { body: { email, password: pw } })
const followLink = (token: string) => h.request('GET', `/api/auth/verify-email?token=${token}`)
const whoAmI = (token?: string) => h.request('GET', '/api/whoami', { token })

/** Signs up and follows the confirmation link. Returns the bearer token of the session that starts. */
async function signUpAndConfirm(email = 'ada@example.edu') {
  await signUp(email)
  const confirmed = await followLink(tokenFromMail(h.mailer.last(email)?.text))
  expect(confirmed.status).toBe(200)
  return confirmed.headers.get('set-auth-token')!
}

afterEach(() => vi.unstubAllGlobals())

describe('sign-up and confirmation', () => {
  it('creates an unconfirmed account, emails a link, and the link signs in', async () => {
    const created = await signUp('ada@example.edu')
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ token: null, user: { email: 'ada@example.edu', emailVerified: false } })
    expect(created.headers.getSetCookie()).toEqual([])
    expect(h.mailer.last('ada@example.edu')?.text).toContain('http://app.test/auth/confirm?token=')

    const early = await signIn('ada@example.edu')
    expect(early.status).toBe(403)
    expect(early.body.code).toBe('EMAIL_NOT_VERIFIED')

    const token = await signUpAndConfirm('ada@example.edu')
    const session = await h.request('GET', '/api/auth/get-session', { token })
    expect(session.body.user).toMatchObject({ email: 'ada@example.edu', emailVerified: true, bannedUntil: null })
    expect((await whoAmI(token)).body).toEqual({ id: session.body.user.id, sessionId: session.body.session.id })
  })

  it('stores addresses in lower case and signs in whatever the case', async () => {
    await signUp('Ada@Example.EDU')
    await followLink(tokenFromMail(h.mailer.last('ada@example.edu')?.text))
    expect((await signIn('ADA@example.edu')).status).toBe(200)
  })

  it('does not reveal that an address is taken', async () => {
    const fresh = await signUp('bo@example.edu')
    await signUpAndConfirm('cy@example.edu')
    h.mailer.clear()

    const again = await signUp('cy@example.edu', 'another password')
    expect(again.status).toBe(fresh.status)
    expect(Object.keys(again.body.user)).toEqual(Object.keys(fresh.body.user))
    expect(again.body).toMatchObject({ token: null, user: { email: 'cy@example.edu', emailVerified: false } })
    expect(h.mailer.last('cy@example.edu')?.subject).toMatch(/Sign-up attempt/)
    // The account keeps the password it had.
    expect((await signIn('cy@example.edu')).status).toBe(200)
    expect((await signIn('cy@example.edu', 'another password')).status).toBe(401)
  })

  it('lets a new sign-up replace an unconfirmed one, so only its password and link work', async () => {
    await signUp('di@example.edu')
    const stale = tokenFromMail(h.mailer.last('di@example.edu')?.text)
    await signUp('di@example.edu', 'another password')
    const fresh = tokenFromMail(h.mailer.last('di@example.edu')?.text)

    expect((await followLink(stale)).status).toBe(401)
    expect((await followLink(fresh)).headers.get('set-auth-token')).toBeTruthy()
    expect((await signIn('di@example.edu')).status).toBe(401)
    expect((await signIn('di@example.edu', 'another password')).status).toBe(200)
    expect(await h.db.$count(users)).toBe(1)
  })

  it('keeps an unconfirmed account that signs in with Google', async () => {
    const [existing] = await h.db.insert(users).values({ email: 'eve@example.edu' }).returning()
    await h.db.insert(accounts).values({ userId: existing!.id, providerId: 'google', accountId: 'g-0' })
    expect((await signUp('eve@example.edu')).status).toBe(200)
    expect(await h.db.select().from(users)).toMatchObject([{ id: existing!.id }])
    expect(h.mailer.last('eve@example.edu')?.subject).toMatch(/Sign-up attempt/)
  })

  it('resends the link on request, and answers the same for an unknown address', async () => {
    await signUp('ed@example.edu')
    h.mailer.clear()
    const known = await h.request('POST', '/api/auth/send-verification-email', { body: { email: 'ed@example.edu' } })
    const unknown = await h.request('POST', '/api/auth/send-verification-email', { body: { email: 'nobody@example.edu' } })
    expect([known.status, known.body]).toEqual([200, { status: true }])
    expect([unknown.status, unknown.body]).toEqual([200, { status: true }])
    expect(h.mailer.sent.map(mail => mail.to)).toEqual(['ed@example.edu'])
    expect((await followLink(tokenFromMail(h.mailer.last()?.text))).headers.get('set-auth-token')).toBeTruthy()
  })

  it('signs in with a confirmation link only once', async () => {
    await signUp('flo@example.edu')
    const link = tokenFromMail(h.mailer.last('flo@example.edu')?.text)
    expect((await followLink(link)).headers.get('set-auth-token')).toBeTruthy()

    const replay = await followLink(link)
    expect(replay.status).toBe(200)
    expect(replay.headers.get('set-auth-token')).toBeNull()
    expect(replay.headers.getSetCookie()).toEqual([])
    expect(await h.db.$count(sessions)).toBe(1)
  })

  it('rejects forged and expired links', async () => {
    const created = await signUp('gus@example.edu')
    const forged = await followLink(`${tokenFromMail(h.mailer.last()?.text)}x`)
    expect([forged.status, forged.body.code]).toEqual([401, 'INVALID_TOKEN'])

    const stale = await createEmailVerificationToken(h.env.AUTH_SECRET, 'gus@example.edu', undefined, -60, { userId: created.body.user.id })
    const expired = await followLink(stale)
    expect([expired.status, expired.body.code]).toEqual([401, 'TOKEN_EXPIRED'])
    expect((await signIn('gus@example.edu')).body.code).toBe('EMAIL_NOT_VERIFIED')
  })

  it('rejects malformed input', async () => {
    const short = await signUp('hal@example.edu', 'short')
    expect([short.status, short.body.code]).toEqual([400, 'PASSWORD_TOO_SHORT'])
    const long = await signUp('hal@example.edu', 'x'.repeat(129))
    expect([long.status, long.body.code]).toEqual([400, 'PASSWORD_TOO_LONG'])
    const invalid = await signUp('not-an-email')
    expect([invalid.status, invalid.body.code]).toEqual([400, 'VALIDATION_ERROR'])
    expect(h.mailer.sent).toEqual([])
  })
})

describe('password sign-in', () => {
  it('rejects a wrong password and an unknown email the same way', async () => {
    await signUpAndConfirm()
    const wrong = await signIn('ada@example.edu', 'wrong password')
    const unknown = await signIn('nobody@example.edu')
    expect(wrong.status).toBe(401)
    expect(wrong.body).toEqual({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' })
    expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body])
  })

  it.each(['$2a$', '$2b$'])('accepts a user id and a %s bcrypt hash carried over from Supabase', async prefix => {
    const id = '6f1c3b0a-5a55-4a8e-9d5c-0c7b5a2f9e11'
    const hash = prefix + (await bcrypt.hash(password, 4)).slice(4)
    await h.db.insert(users).values({ id, email: 'old@example.edu', emailVerified: true })
    await h.db.insert(accounts).values({ userId: id, providerId: 'credential', accountId: id, password: hash })

    const signedIn = await signIn('old@example.edu')
    expect(signedIn.status).toBe(200)
    expect(signedIn.body.user.id).toBe(id)
    expect((await signIn('old@example.edu', 'wrong password')).status).toBe(401)
  })

  it('hashes new passwords with argon2id', async () => {
    await signUp('ada@example.edu')
    const [account] = await h.db.select().from(accounts)
    expect(account).toMatchObject({ providerId: 'credential', password: expect.stringMatching(/^\$argon2id\$/) })
  })

  it('refuses a banned user and stops the sessions they have, until the ban ends', async () => {
    const token = await signUpAndConfirm()
    const ban = (until: Date) => h.db.update(users).set({ bannedUntil: until })

    await ban(new Date(Date.now() + DAY))
    const refused = await signIn('ada@example.edu')
    expect([refused.status, refused.body]).toEqual([403, { code: 'USER_BANNED', message: 'This account is suspended.' }])
    // Only someone who knows the password learns of the ban.
    expect((await signIn('ada@example.edu', 'wrong password')).status).toBe(401)
    expect((await whoAmI(token)).status).toBe(401)
    const session = await h.request('GET', '/api/auth/get-session', { token })
    expect([session.status, session.body.code]).toEqual([403, 'USER_BANNED'])

    await ban(new Date(Date.now() - 1000))
    expect((await whoAmI(token)).status).toBe(200)
    expect((await signIn('ada@example.edu')).status).toBe(200)
  })

  it('takes a ban however far ahead, the same in the API and in the rules, and refuses one without an end', async () => {
    const token = await signUpAndConfirm()
    const [{ id }] = await h.db.select({ id: users.id }).from(users) as [{ id: string }]
    await h.db.update(users).set({ bannedUntil: new Date('9999-12-31T00:00:00Z') })
    expect((await whoAmI(token)).status).toBe(401)
    expect(await holds(h.db, inGoodStanding(id))).toBe(false)

    const endless = await h.db.update(users).set({ bannedUntil: sql`'infinity'` }).catch((error: unknown) => error)
    expect(endless).toBeInstanceOf(Error)
    expect((endless as Error).cause).toMatchObject({ code: '23514', constraint: 'users_banned_until_finite' })
  })

  it('lets a banned user sign out', async () => {
    const { token } = await h.user()
    await h.db.update(users).set({ bannedUntil: new Date(Date.now() + DAY) })
    expect((await h.request('POST', '/api/auth/sign-out', { token })).status).toBe(200)
    expect(await h.db.$count(sessions)).toBe(0)
  })
})

describe('sessions', () => {
  it('work as a cookie or as a bearer token', async () => {
    await signUpAndConfirm()
    const signedIn = await signIn('ada@example.edu')
    expect(signedIn.headers.getSetCookie()[0]).toMatch(/^pebble\.session_token=.+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/)

    const byCookie = await h.request('GET', '/api/whoami', { headers: { Cookie: cookieOf(signedIn) } })
    const byToken = await whoAmI(signedIn.headers.get('set-auth-token')!)
    expect(byCookie.status).toBe(200)
    expect(byToken.body).toEqual(byCookie.body)
  })

  it('end at once when signing out', async () => {
    const token = await signUpAndConfirm()
    expect((await h.request('POST', '/api/auth/sign-out', { token })).body).toEqual({ success: true })
    expect((await whoAmI(token)).status).toBe(401)
    expect((await h.request('GET', '/api/auth/get-session', { token })).body).toBeNull()
  })

  it('reject missing, unsigned and forged tokens with the standard error', async () => {
    const { token } = await h.user()
    const [sessionToken, signature] = token.split('.')
    for (const bad of [undefined, sessionToken, `${sessionToken}.${signature!.replace(/^./, c => (c === 'A' ? 'B' : 'A'))}`, 'nonsense']) {
      const refused = await whoAmI(bad)
      expect(refused.status).toBe(401)
      expect(refused.body).toEqual({ error: { code: 'unauthenticated', message: 'Sign in to continue.' } })
    }
  })

  it('stop working when they expire, and only the client fetching its session extends them', async () => {
    const { token } = await h.user()
    const expiry = async () => (await h.db.select().from(sessions))[0]!.expiresAt.getTime()

    await h.db.update(sessions).set({ expiresAt: new Date(Date.now() + DAY) })
    expect((await whoAmI(token)).status).toBe(200)
    expect(await expiry()).toBeLessThan(Date.now() + 2 * DAY)
    await h.request('GET', '/api/auth/get-session', { token })
    expect(await expiry()).toBeGreaterThan(Date.now() + 29 * DAY)

    await h.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await whoAmI(token)).status).toBe(401)
    expect((await h.request('GET', '/api/auth/get-session', { token })).body).toBeNull()
  })

  it('carried by a cookie accept writes only from our own pages', async () => {
    await signUpAndConfirm()
    const Cookie = cookieOf(await signIn('ada@example.edu'))

    for (const path of ['/api/whoami', '/api/auth/sign-out']) {
      const foreign = await h.request('POST', path, { headers: { Cookie, Origin: 'https://evil.example' } })
      expect([foreign.status, foreign.body.error.code]).toEqual([403, 'origin_not_allowed'])
    }
    // Better Auth also refuses a cookie that arrives without saying where from.
    const anonymous = await h.request('POST', '/api/auth/sign-out', { headers: { Cookie } })
    expect([anonymous.status, anonymous.body.code]).toEqual([403, 'MISSING_OR_NULL_ORIGIN'])

    expect((await h.request('POST', '/api/whoami', { headers: { Cookie, ...fromApp } })).status).toBe(200)
    expect((await h.request('POST', '/api/auth/sign-out', { headers: { Cookie, ...fromApp } })).status).toBe(200)
    expect((await h.request('GET', '/api/whoami', { headers: { Cookie } })).status).toBe(401)
  })

  it('can be started from the native app, which calls from another origin and reads the token header', async () => {
    await signUpAndConfirm()
    const native = { Origin: 'https://localhost', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }

    const preflight = await h.request('OPTIONS', '/api/auth/sign-in/email', {
      headers: { ...native, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://localhost')
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull()

    const signedIn = await h.request('POST', '/api/auth/sign-in/email', { headers: native, body: { email: 'ada@example.edu', password } })
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('Access-Control-Allow-Origin')).toBe('https://localhost')
    expect(signedIn.headers.get('Access-Control-Expose-Headers')).toContain('set-auth-token')
    expect((await h.request('POST', '/api/whoami', { headers: native, token: signedIn.headers.get('set-auth-token')! })).status).toBe(200)
  })
})

describe('password reset', () => {
  const forgot = (email: string) => h.request('POST', '/api/auth/request-password-reset', { body: { email } })
  const reset = (token: string, newPassword: string) => h.request('POST', '/api/auth/reset-password', { body: { token, newPassword } })

  it('emails a link that sets a new password once and ends every session', async () => {
    const token = await signUpAndConfirm()
    h.mailer.clear()
    expect((await forgot('ada@example.edu')).status).toBe(200)
    const mail = h.mailer.last('ada@example.edu')
    expect(mail?.text).toContain('http://app.test/auth/reset?token=')
    // Only a hash of the token is stored.
    expect((await h.db.select().from(verifications))[0]!.identifier).not.toContain(tokenFromMail(mail?.text))

    expect((await reset(tokenFromMail(mail?.text), 'another password')).body).toEqual({ status: true })
    expect((await whoAmI(token)).status).toBe(401)
    expect((await signIn('ada@example.edu')).status).toBe(401)
    expect((await signIn('ada@example.edu', 'another password')).status).toBe(200)

    const replay = await reset(tokenFromMail(mail?.text), 'a third password')
    expect([replay.status, replay.body.code]).toEqual([400, 'INVALID_TOKEN'])
    expect((await signIn('ada@example.edu', 'another password')).status).toBe(200)
  })

  it('answers the same for an unknown address', async () => {
    await signUpAndConfirm()
    h.mailer.clear()
    const known = await forgot('ada@example.edu')
    const unknown = await forgot('nobody@example.edu')
    expect([unknown.status, unknown.body]).toEqual([known.status, known.body])
    expect(h.mailer.sent.map(mail => mail.to)).toEqual(['ada@example.edu'])
  })

  it('confirms the address of an account that never followed its confirmation link', async () => {
    await signUp('ada@example.edu')
    await forgot('ada@example.edu')
    await reset(tokenFromMail(h.mailer.last()?.text), 'another password')
    expect((await signIn('ada@example.edu', 'another password')).status).toBe(200)
  })

  it('gives an account that only signs in with Google its first password', async () => {
    const [ada] = await h.db.insert(users).values({ email: 'ada@example.edu', emailVerified: true }).returning()
    await h.db.insert(accounts).values({ userId: ada!.id, providerId: 'google', accountId: 'g-1' })

    await forgot('ada@example.edu')
    await reset(tokenFromMail(h.mailer.last()?.text), password)
    const signedIn = await signIn('ada@example.edu')
    expect(signedIn.body.user.id).toBe(ada!.id)
    // What the client shows as the account's ways of signing in.
    const methods = await h.request('GET', '/api/auth/list-accounts', { token: signedIn.headers.get('set-auth-token')! })
    expect(methods.body.map((account: { providerId: string }) => account.providerId).sort()).toEqual(['credential', 'google'])
  })
})

describe('changing the password', () => {
  it('needs the current password and can end the other sessions', async () => {
    const elsewhere = await signUpAndConfirm()
    const here = (await signIn('ada@example.edu')).headers.get('set-auth-token')!
    const change = (currentPassword: string) =>
      h.request('POST', '/api/auth/change-password', { token: here, body: { currentPassword, newPassword: 'another password', revokeOtherSessions: true } })

    const wrong = await change('wrong password')
    expect([wrong.status, wrong.body.code]).toEqual([400, 'INVALID_PASSWORD'])
    expect((await whoAmI(elsewhere)).status).toBe(200)

    const changed = await change(password)
    expect(changed.status).toBe(200)
    expect((await whoAmI(elsewhere)).status).toBe(401)
    // This session is replaced too; the response carries its successor.
    expect((await whoAmI(here)).status).toBe(401)
    expect((await whoAmI(changed.headers.get('set-auth-token')!)).status).toBe(200)
    expect((await signIn('ada@example.edu', 'another password')).status).toBe(200)
  })

  it('needs a session', async () => {
    const refused = await h.request('POST', '/api/auth/change-password', { body: { currentPassword: password, newPassword: 'another password' } })
    expect(refused.status).toBe(401)
  })
})

describe('changing the email', () => {
  const change = (token: string, newEmail: string) => h.request('POST', '/api/auth/change-email', { token, body: { newEmail } })

  it('asks the current address first, then the new one', async () => {
    const token = await signUpAndConfirm()
    h.mailer.clear()
    expect((await change(token, 'Ada.New@example.edu')).body).toEqual({ status: true })
    expect(h.mailer.sent.map(mail => mail.to)).toEqual(['ada@example.edu'])
    const first = h.mailer.last('ada@example.edu')!.text
    expect(first).toContain('ada.new@example.edu')
    expect(first).toMatch(/http:\/\/app\.test\/auth\/email-change\?token=[^&\s]+&step=current/)

    expect((await followLink(tokenFromMail(first))).body).toEqual({ status: true })
    const second = h.mailer.last('ada.new@example.edu')!.text
    expect(second).toMatch(/http:\/\/app\.test\/auth\/email-change\?token=[^&\s]+&step=new/)
    expect((await h.db.select().from(users))[0]!.email).toBe('ada@example.edu')

    const done = await followLink(tokenFromMail(second))
    expect(done.body).toMatchObject({ status: true, user: { email: 'ada.new@example.edu', emailVerified: true } })
    expect((await signIn('ada.new@example.edu')).status).toBe(200)
    expect((await signIn('ada@example.edu')).status).toBe(401)
    expect((await whoAmI(token)).status).toBe(200)

    // Neither link works again.
    for (const used of [first, second]) expect((await followLink(tokenFromMail(used))).status).toBe(401)
  })

  it('says nothing when another account uses the address', async () => {
    const token = await signUpAndConfirm()
    await h.user({ email: 'taken@example.edu' })
    h.mailer.clear()
    expect((await change(token, 'taken@example.edu')).body).toEqual({ status: true })
    expect(h.mailer.sent).toEqual([])
  })

  it('needs a session', async () => {
    expect((await h.request('POST', '/api/auth/change-email', { body: { newEmail: 'x@example.edu' } })).status).toBe(401)
  })
})

type GoogleProfile = { sub: string, email: string, email_verified?: boolean, name?: string }

/**
 * Plays the browser at Google's consent page: Google returns to the callback with a code, and
 * answers the code with `profile`. `started` carries the state cookie. Returns where it ends.
 */
async function returnFromGoogle(consentUrl: string, started: { headers: Headers }, profile: GoogleProfile) {
  const consent = new URL(consentUrl)
  expect(consent.origin + consent.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
  expect(consent.searchParams.get('client_id')).toBe('google-client')
  expect(consent.searchParams.get('redirect_uri')).toBe('http://app.test/api/auth/callback/google')

  // Better Auth trades the code at Google's token endpoint and reads the profile from the id token.
  const idToken = ['{"alg":"none"}', JSON.stringify({ email_verified: true, ...profile }), ''].map(part => Buffer.from(part).toString('base64url')).join('.')
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string | URL | Request) => {
    asked.push(String(url))
    return Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 3600, id_token: idToken })
  })
  const landed = await withGoogle.app.request(`/api/auth/callback/google?code=code&state=${consent.searchParams.get('state')}`, { headers: { Cookie: cookieOf(started) } })
  expect(asked).toEqual(['https://oauth2.googleapis.com/token'])
  return landed
}

describe('Google sign-in', () => {
  const g = withGoogle
  /** Runs the redirect flow as a browser would, with Google answering `profile`. Returns where it ends. */
  async function signInWithGoogle(profile: GoogleProfile) {
    const start = await g.request('POST', '/api/auth/sign-in/social', { headers: fromApp, body: { provider: 'google', callbackURL: '/home' } })
    return returnFromGoogle(start.body.url, start, profile)
  }
  const signedInAs = async (landed: Response) => (await g.request('GET', '/api/auth/get-session', { headers: { Cookie: cookieOf(landed) } })).body?.user

  it('tells the client whether it is available', async () => {
    expect((await g.request('GET', '/api/auth/providers')).body).toEqual({ google: true })
    expect((await h.request('GET', '/api/auth/providers')).body).toEqual({ google: false })
    const start = await h.request('POST', '/api/auth/sign-in/social', { headers: fromApp, body: { provider: 'google', callbackURL: '/home' } })
    expect([start.status, start.body.code]).toEqual([404, 'PROVIDER_NOT_FOUND'])
  })

  it('creates a confirmed account and returns to the page that asked', async () => {
    const landed = await signInWithGoogle({ sub: 'g-1', email: 'Ada@Example.edu', name: 'Ada L.' })
    expect([landed.status, landed.headers.get('Location')]).toEqual([302, '/home'])
    expect(await signedInAs(landed)).toMatchObject({ email: 'ada@example.edu', emailVerified: true, name: 'Ada L.' })
    expect(await g.db.select().from(accounts)).toMatchObject([{ providerId: 'google', accountId: 'g-1', password: null }])
  })

  it('finds an account carried over from Supabase by its Google subject id', async () => {
    const id = '6f1c3b0a-5a55-4a8e-9d5c-0c7b5a2f9e11'
    await g.db.insert(users).values({ id, email: 'old@example.edu', emailVerified: true })
    await g.db.insert(accounts).values({ userId: id, providerId: 'google', accountId: 'g-2' })
    const landed = await signInWithGoogle({ sub: 'g-2', email: 'renamed@gmail.com' })
    expect(await signedInAs(landed)).toMatchObject({ id, email: 'old@example.edu' })
    expect(await g.db.$count(users)).toBe(1)
  })

  it('links to a confirmed account with the same email', async () => {
    const { id } = await g.user({ email: 'ada@example.edu' })
    expect(await signedInAs(await signInWithGoogle({ sub: 'g-3', email: 'ada@example.edu' }))).toMatchObject({ id })
    expect(await g.db.select().from(accounts)).toMatchObject([{ userId: id, providerId: 'google', accountId: 'g-3' }])
  })

  it('does not link to an account that has not confirmed its email, or when Google has not', async () => {
    await g.db.insert(users).values({ email: 'ada@example.edu' })
    await g.user({ email: 'bo@example.edu' })
    for (const profile of [{ sub: 'g-4', email: 'ada@example.edu' }, { sub: 'g-5', email: 'bo@example.edu', email_verified: false }]) {
      const landed = await signInWithGoogle(profile)
      expect([landed.status, landed.headers.get('Location')]).toEqual([302, 'http://app.test/login?error=account_not_linked'])
      expect(await signedInAs(landed)).toBeUndefined()
    }
    expect(await g.db.$count(accounts)).toBe(0)
  })

  it('refuses a banned user', async () => {
    const { id } = await g.user({ email: 'ada@example.edu' })
    await g.db.update(users).set({ bannedUntil: new Date(Date.now() + DAY) }).where(eq(users.id, id))
    const landed = await signInWithGoogle({ sub: 'g-6', email: 'ada@example.edu' })
    expect(landed.status).toBe(302)
    expect(new URL(landed.headers.get('Location')!).searchParams.get('error')).toBe('USER_BANNED')
    expect(await signedInAs(landed)).toBeUndefined()
  })

  it('only returns to our own pages', async () => {
    const start = await g.request('POST', '/api/auth/sign-in/social', { headers: fromApp, body: { provider: 'google', callbackURL: 'https://evil.example/home' } })
    expect([start.status, start.body.code]).toEqual([403, 'INVALID_CALLBACK_URL'])
  })

  it('has no route that attaches or detaches a way of signing in by hand', async () => {
    const { token } = await g.user()
    for (const path of ['/api/auth/link-social', '/api/auth/unlink-account']) {
      const refused = await g.app.request(path, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', providerId: 'google', callbackURL: '/home' }),
      })
      expect(refused.status).toBe(404)
    }
  })

  it('does not accept an id token posted by a client', async () => {
    const posted = await g.request('POST', '/api/auth/sign-in/social', { headers: fromApp, body: { provider: 'google', idToken: { token: 'a.b.c' } } })
    expect([posted.status, posted.body.code]).toEqual([404, 'ID_TOKEN_NOT_SUPPORTED'])
  })
})

describe('Google sign-in in the Android app', () => {
  const g = withGoogle
  const SCHEME = 'garden.pebble.android'
  const verifier = 'a-verifier-the-app-keeps-to-itself-0123456789'
  const challengeOf = (value: string) => createHash('sha256').update(value).digest('base64url')
  const fromNativeApp = { Origin: 'https://localhost' }

  const start = (query: Record<string, string>) => g.app.request(`/api/auth/native/google?${new URLSearchParams(query)}`)

  /** Runs the flow in the browser the app opened. Returns where the browser is sent at the end. */
  async function signInInBrowser(profile: GoogleProfile, query: Record<string, string> = { scheme: SCHEME, challenge: challengeOf(verifier) }) {
    const started = await start(query)
    expect(started.status).toBe(302)
    return returnFromGoogle(started.headers.get('Location')!, started, profile)
  }

  const returned = (landed: Response) => new URL(landed.headers.get('Location')!)
  const exchange = (code: string, withVerifier = verifier) =>
    g.request('POST', '/api/auth/native/google/exchange', { headers: fromNativeApp, body: { code, verifier: withVerifier } })

  async function codeFor(profile: GoogleProfile) {
    const landed = await signInInBrowser(profile)
    const back = returned(landed)
    expect(`${back.protocol}//${back.host}`).toBe(`${SCHEME}://google`)
    return back.searchParams.get('code')!
  }

  it('returns to the app with a code that the app trades for a bearer token', async () => {
    const landed = await signInInBrowser({ sub: 'g-1', email: 'ada@example.edu' })
    expect(landed.status).toBe(302)
    const back = returned(landed)
    expect([back.protocol, back.host, [...back.searchParams.keys()]]).toEqual([`${SCHEME}:`, 'google', ['code']])
    // The browser does not keep the session: no session cookie, and nothing in the address grants one.
    expect(landed.headers.getSetCookie().filter(cookie => cookie.startsWith('pebble.session_token='))).toEqual([])

    const traded = await exchange(back.searchParams.get('code')!)
    expect(traded.status).toBe(200)
    expect(traded.body).toMatchObject({ user: { email: 'ada@example.edu' } })
    const token = traded.headers.get('set-auth-token')!
    expect((await whoAmI(token)).body).toMatchObject({ id: traded.body.user.id })
  })

  it('returns to the scheme of the build that asked', async () => {
    const landed = await signInInBrowser({ sub: 'g-2', email: 'ada@example.edu' }, { scheme: `${SCHEME}.dev`, challenge: challengeOf(verifier) })
    expect(returned(landed).protocol).toBe(`${SCHEME}.dev:`)
  })

  it('only returns to the app\'s own schemes', async () => {
    for (const scheme of ['https', 'evil.example', 'garden.pebble.android.evil', '']) {
      const refused = await start({ scheme, challenge: challengeOf(verifier) })
      expect(refused.status).toBe(400)
      expect(refused.headers.get('Location')).toBeNull()
    }
    for (const challenge of ['', 'short', `${challengeOf(verifier)}=`]) {
      expect((await start({ scheme: SCHEME, challenge })).status).toBe(400)
    }
  })

  it('needs Google to be configured', async () => {
    const refused = await h.app.request(`/api/auth/native/google?${new URLSearchParams({ scheme: SCHEME, challenge: challengeOf(verifier) })}`)
    expect(refused.status).toBe(404)
  })

  it('takes each code once', async () => {
    const code = await codeFor({ sub: 'g-3', email: 'ada@example.edu' })
    expect((await exchange(code)).status).toBe(200)
    const again = await exchange(code)
    expect([again.status, again.body.code]).toEqual([400, 'INVALID_CODE'])
    expect(again.headers.get('set-auth-token')).toBeNull()
  })

  it('takes a code only with the verifier its challenge was made from, and spends it on a wrong one', async () => {
    const code = await codeFor({ sub: 'g-4', email: 'ada@example.edu' })
    const wrong = await exchange(code, 'another-verifier-another-app-made-up-0123456789')
    expect([wrong.status, wrong.body.code]).toEqual([400, 'INVALID_CODE'])
    expect(wrong.headers.get('set-auth-token')).toBeNull()
    expect((await exchange(code)).body.code).toBe('INVALID_CODE')
    expect((await exchange('not-a-code')).body.code).toBe('INVALID_CODE')
  })

  it('expires a code after a minute', async () => {
    const code = await codeFor({ sub: 'g-5', email: 'ada@example.edu' })
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] })
    try {
      expect((await exchange(code)).body.code).toBe('INVALID_CODE')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stands for the one session it was made for, and is worthless once that session ends', async () => {
    const first = await codeFor({ sub: 'g-6', email: 'ada@example.edu' })
    const second = await codeFor({ sub: 'g-6', email: 'ada@example.edu' })
    const [one, two] = [await exchange(first), await exchange(second)]
    const sessionOf = async (token: string) => (await g.request('GET', '/api/auth/get-session', { token })).body.session.id
    expect(await sessionOf(one.headers.get('set-auth-token')!)).not.toBe(await sessionOf(two.headers.get('set-auth-token')!))

    const third = await codeFor({ sub: 'g-6', email: 'ada@example.edu' })
    await g.db.delete(sessions)
    expect((await exchange(third)).body.code).toBe('INVALID_CODE')
  })

  it('refuses a user who was banned after the code was made', async () => {
    const code = await codeFor({ sub: 'g-7', email: 'ada@example.edu' })
    await g.db.update(users).set({ bannedUntil: new Date(Date.now() + DAY) })
    const refused = await exchange(code)
    expect([refused.status, refused.body.code]).toEqual([403, 'USER_BANNED'])
  })

  it('returns a refused sign-in to the app with its reason', async () => {
    await g.db.insert(users).values({ email: 'ada@example.edu' })
    const landed = await signInInBrowser({ sub: 'g-8', email: 'ada@example.edu' })
    expect(returned(landed).toString()).toBe(`${SCHEME}://google?error=account_not_linked`)
    expect(await g.db.$count(sessions)).toBe(0)
  })

  it('leaves the web flow returning to the web app', async () => {
    const started = await g.request('POST', '/api/auth/sign-in/social', { headers: fromApp, body: { provider: 'google', callbackURL: '/home' } })
    const landed = await returnFromGoogle(started.body.url, started, { sub: 'g-9', email: 'ada@example.edu' })
    expect(landed.headers.get('Location')).toBe('/home')
    expect(landed.headers.getSetCookie().some(cookie => cookie.startsWith('pebble.session_token='))).toBe(true)
  })

  it('counts code trades against the sign-in limit', async () => {
    for (let i = 0; i < 30; i++) expect((await exchange(`guess-${i}`)).status).toBe(400)
    expect((await exchange('guess')).status).toBe(429)
  })
})

describe('limits', () => {
  it('stop repeated attempts from one client', async () => {
    const attempt = () => signIn('nobody@example.edu')
    for (let i = 0; i < 30; i++) expect((await attempt()).status).toBe(401)
    const refused = await attempt()
    expect(refused.status).toBe(429)
    expect(refused.body).toEqual({ code: 'RATE_LIMITED', message: 'Too many attempts. Please wait and try again.' })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    // The routes that take a password share the limit; the others have their own.
    expect((await signUp('new@example.edu')).status).toBe(429)
    expect((await followLink('x')).status).toBe(401)
  })

  it('count a client behind the proxy by its own address', async () => {
    const from = (forwardedFor: string) => behindProxy.request('GET', '/api/auth/verify-email?token=x', { headers: { 'X-Forwarded-For': forwardedFor } })
    for (let i = 0; i < 30; i++) expect((await from('203.0.113.7')).status).toBe(401)
    expect((await from('203.0.113.7')).status).toBe(429)
    expect((await from('203.0.113.8')).status).toBe(401)
    // Only the hop the proxy appended counts; what the client claimed before it does not.
    expect((await from('203.0.113.8, 203.0.113.7')).status).toBe(429)
  })

  it('send one address at most five mails an hour, without saying so', async () => {
    await signUpAndConfirm()
    h.mailer.clear()
    for (let i = 0; i < 7; i++) expect((await h.request('POST', '/api/auth/request-password-reset', { body: { email: 'ada@example.edu' } })).status).toBe(200)
    // The confirmation mail was the first of the five.
    expect(h.mailer.sent).toHaveLength(4)
  })
})

describe('helpers for other modules', () => {
  it('the harness creates a signed-in user without going through sign-up', async () => {
    const ada = await h.user({ email: 'ada@example.edu' })
    expect((await whoAmI(ada.token)).body).toMatchObject({ id: ada.id })
    expect(h.mailer.sent).toEqual([])
  })

  it('deleteUser removes the user and signs them out everywhere', async () => {
    const token = await signUpAndConfirm()
    const [{ id }] = await h.db.select().from(users) as [typeof users.$inferSelect]
    await deleteUser(h.db, id)
    expect((await whoAmI(token)).status).toBe(401)
    expect([await h.db.$count(users), await h.db.$count(sessions), await h.db.$count(accounts)]).toEqual([0, 0, 0])
  })

  it('pruneAuth deletes expired sessions and link tokens only', async () => {
    const ada = await h.user()
    await h.user()
    await h.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, ada.id))
    await h.db.insert(verifications).values([
      { identifier: 'old', value: 'x', expiresAt: new Date(Date.now() - 1000) },
      { identifier: 'new', value: 'x', expiresAt: new Date(Date.now() + DAY) },
    ])
    await pruneAuth(h.db)
    expect(await h.db.$count(sessions)).toBe(1)
    expect((await h.db.select().from(verifications)).map(row => row.identifier)).toEqual(['new'])
  })
})
