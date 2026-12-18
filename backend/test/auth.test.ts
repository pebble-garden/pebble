import bcrypt from 'bcryptjs'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { users } from '../src/auth/schema.js'
import { completeGoogleSignIn } from '../src/auth/service.js'
import { notifyOnly } from '../src/realtime/hub.js'
import { testEnv, tokenFromMail, createHarness } from './harness.js'

const h = createHarness()
const password = 'correct horse battery'

async function signUpAndConfirm(email = 'ada@example.edu') {
  const signup = await h.request('POST', '/api/auth/signup', { body: { email, password } })
  expect(signup.status).toBe(202)
  const confirm = await h.request('POST', '/api/auth/confirm', { body: { token: tokenFromMail(h.mailer.last(email)?.text) } })
  expect(confirm.status).toBe(200)
  return confirm.body as { accessToken: string, refreshToken: string, user: { id: string, email: string } }
}

/** Pretends the session behind `accessToken` signed in long ago. */
async function ageSession(userId: string) {
  await h.db.execute(sql`update sessions set authenticated_at = now() - interval '2 days' where user_id = ${userId}`)
}

describe('sign-up and confirmation', () => {
  it('creates an unconfirmed account, emails a link, and the link signs in', async () => {
    const session = await signUpAndConfirm()
    expect(session.user).toMatchObject({ email: 'ada@example.edu', emailConfirmed: true, hasPassword: true, providers: ['email'] })
    const me = await h.request('GET', '/api/auth/me', { token: session.accessToken })
    expect(me.status).toBe(200)
    expect(me.body.id).toBe(session.user.id)
  })

  it('normalizes email case and whitespace', async () => {
    await h.request('POST', '/api/auth/signup', { body: { email: '  Ada@Example.EDU ', password } })
    expect(h.mailer.last('ada@example.edu')).toBeDefined()
  })

  it('refuses password sign-in until the email is confirmed', async () => {
    await h.request('POST', '/api/auth/signup', { body: { email: 'bo@example.edu', password } })
    const result = await h.request('POST', '/api/auth/signin', { body: { email: 'bo@example.edu', password } })
    expect(result.status).toBe(403)
    expect(result.body.error.code).toBe('email_not_confirmed')
  })

  it('does not reveal that an address is taken', async () => {
    await signUpAndConfirm('cy@example.edu')
    h.mailer.clear()
    await h.db.execute(sql`delete from rate_limits`)
    const again = await h.request('POST', '/api/auth/signup', { body: { email: 'cy@example.edu', password: 'another password' } })
    expect(again.status).toBe(202)
    expect(again.body).toEqual({ status: 'confirmation_sent' })
    expect(h.mailer.last('cy@example.edu')?.subject).toMatch(/Sign-up attempt/)
    // The existing password still works and was not replaced.
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'cy@example.edu', password } })).status).toBe(200)
  })

  it('accepts each confirmation link once, and only the newest one', async () => {
    await h.request('POST', '/api/auth/signup', { body: { email: 'di@example.edu', password } })
    const first = tokenFromMail(h.mailer.last('di@example.edu')?.text)
    await h.db.execute(sql`delete from rate_limits`)
    await h.request('POST', '/api/auth/confirm/resend', { body: { email: 'di@example.edu' } })
    const second = tokenFromMail(h.mailer.last('di@example.edu')?.text)
    expect((await h.request('POST', '/api/auth/confirm', { body: { token: first } })).body.error.code).toBe('link_expired')
    expect((await h.request('POST', '/api/auth/confirm', { body: { token: second } })).status).toBe(200)
    expect((await h.request('POST', '/api/auth/confirm', { body: { token: second } })).status).toBe(400)
  })

  it('rejects malformed input with the standard error body', async () => {
    const result = await h.request('POST', '/api/auth/signup', { body: { email: 'nope', password: 'short' } })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('invalid_request')
    expect(result.body.error.details.map((issue: { path: string }) => issue.path).sort()).toEqual(['email', 'password'])
  })
})

describe('password sign-in', () => {
  it('rejects a wrong password and an unknown email the same way', async () => {
    await signUpAndConfirm()
    const wrong = await h.request('POST', '/api/auth/signin', { body: { email: 'ada@example.edu', password: 'wrong password' } })
    const unknown = await h.request('POST', '/api/auth/signin', { body: { email: 'nobody@example.edu', password } })
    expect(wrong.status).toBe(400)
    expect(unknown.status).toBe(400)
    expect(wrong.body).toEqual(unknown.body)
    expect(wrong.body.error.code).toBe('invalid_credentials')
  })

  it('accepts bcrypt hashes migrated from Supabase and upgrades them to argon2id', async () => {
    await h.db.insert(users).values({
      email: 'old@example.edu', emailConfirmedAt: new Date(), passwordHash: await bcrypt.hash(password, 10),
    })
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'old@example.edu', password } })).status).toBe(200)
    const [user] = await h.db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.email, 'old@example.edu'))
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/)
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'old@example.edu', password } })).status).toBe(200)
  })

  it('refuses suspended accounts', async () => {
    const session = await signUpAndConfirm()
    await h.db.execute(sql`update users set banned_until = now() + interval '1 day'`)
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'ada@example.edu', password } })).body.error.code).toBe('user_banned')
    expect((await h.request('GET', '/api/auth/me', { token: session.accessToken })).status).toBe(401)
  })

  it('rate limits repeated attempts on one address', async () => {
    await signUpAndConfirm()
    let last = 0
    for (let i = 0; i < 11; i++) last = (await h.request('POST', '/api/auth/signin', { body: { email: 'ada@example.edu', password: 'wrong password' } })).status
    expect(last).toBe(429)
  })
})

describe('sessions', () => {
  it('rotates refresh tokens', async () => {
    const session = await signUpAndConfirm()
    const next = await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })
    expect(next.status).toBe(200)
    expect(next.body.refreshToken).not.toBe(session.refreshToken)
    expect((await h.request('GET', '/api/auth/me', { token: next.body.accessToken })).status).toBe(200)
  })

  it('tolerates a replay inside the grace period', async () => {
    const session = await signUpAndConfirm()
    await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })
    expect((await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })).status).toBe(200)
  })

  it('ends the whole session when a used refresh token is replayed later', async () => {
    const session = await signUpAndConfirm()
    const next = await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })
    await h.db.execute(sql`update refresh_tokens set used_at = now() - interval '1 minute' where used_at is not null`)
    const replay = await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })
    expect(replay.status).toBe(401)
    expect(replay.body.error.code).toBe('invalid_refresh_token')
    expect((await h.request('POST', '/api/auth/refresh', { body: { refreshToken: next.body.refreshToken } })).status).toBe(401)
    expect((await h.request('GET', '/api/auth/me', { token: next.body.accessToken })).status).toBe(401)
  })

  it('signing out invalidates the access token immediately', async () => {
    const session = await signUpAndConfirm()
    expect((await h.request('POST', '/api/auth/signout', { token: session.accessToken })).status).toBe(204)
    expect((await h.request('GET', '/api/auth/me', { token: session.accessToken })).status).toBe(401)
    expect((await h.request('POST', '/api/auth/refresh', { body: { refreshToken: session.refreshToken } })).status).toBe(401)
  })

  it('rejects missing and forged tokens', async () => {
    expect((await h.request('GET', '/api/auth/me')).status).toBe(401)
    const forged = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4Iiwic2lkIjoieSJ9.c2lnbmF0dXJl'
    expect((await h.request('GET', '/api/auth/me', { token: forged })).body.error.code).toBe('unauthenticated')
  })
})

describe('password reset', () => {
  it('emails a link that sets a new password and ends other sessions', async () => {
    const old = await signUpAndConfirm()
    await h.db.execute(sql`delete from rate_limits`)
    expect((await h.request('POST', '/api/auth/password/forgot', { body: { email: 'ada@example.edu' } })).status).toBe(202)
    const token = tokenFromMail(h.mailer.last('ada@example.edu')?.text)
    const reset = await h.request('POST', '/api/auth/password/reset', { body: { token, password: 'a brand new password' } })
    expect(reset.status).toBe(200)
    expect((await h.request('GET', '/api/auth/me', { token: old.accessToken })).status).toBe(401)
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'ada@example.edu', password: 'a brand new password' } })).status).toBe(200)
  })

  it('answers the same for unknown addresses', async () => {
    const result = await h.request('POST', '/api/auth/password/forgot', { body: { email: 'nobody@example.edu' } })
    expect(result.status).toBe(202)
    expect(h.mailer.sent).toHaveLength(0)
  })
})

describe('changing the password', () => {
  it('is allowed right after signing in', async () => {
    const session = await signUpAndConfirm()
    expect((await h.request('POST', '/api/auth/password', { token: session.accessToken, body: { password: 'a brand new password' } })).status).toBe(204)
  })

  it('needs an emailed code when the sign-in is old', async () => {
    const session = await signUpAndConfirm()
    await ageSession(session.user.id)
    const needed = await h.request('POST', '/api/auth/password', { token: session.accessToken, body: { password: 'a brand new password' } })
    expect(needed.status).toBe(401)
    expect(needed.body.error.code).toBe('reauthentication_needed')

    await h.db.execute(sql`delete from rate_limits`)
    expect((await h.request('POST', '/api/auth/reauthenticate', { token: session.accessToken })).status).toBe(202)
    const code = /\b(\d{6})\b/.exec(h.mailer.last('ada@example.edu')!.text)![1]
    const wrong = await h.request('POST', '/api/auth/password', { token: session.accessToken, body: { password: 'a brand new password', code: code === '000000' ? '111111' : '000000' } })
    expect(wrong.body.error.code).toBe('reauthentication_not_valid')
    expect((await h.request('POST', '/api/auth/password', { token: session.accessToken, body: { password: 'a brand new password', code } })).status).toBe(204)
  })

  it('refuses the current password', async () => {
    const session = await signUpAndConfirm()
    expect((await h.request('POST', '/api/auth/password', { token: session.accessToken, body: { password } })).body.error.code).toBe('same_password')
  })
})

describe('changing the email', () => {
  it('needs both the old and the new address to confirm', async () => {
    const session = await signUpAndConfirm()
    await h.db.execute(sql`delete from rate_limits`)
    expect((await h.request('POST', '/api/auth/email', { token: session.accessToken, body: { email: 'ada@new.edu' } })).status).toBe(202)
    const oldToken = tokenFromMail(h.mailer.last('ada@example.edu')?.text)
    const newToken = tokenFromMail(h.mailer.last('ada@new.edu')?.text)
    expect((await h.request('POST', '/api/auth/email/confirm', { body: { token: newToken } })).body).toEqual({ status: 'pending', email: 'ada@new.edu' })
    expect((await h.request('GET', '/api/auth/me', { token: session.accessToken })).body.email).toBe('ada@example.edu')
    expect((await h.request('POST', '/api/auth/email/confirm', { body: { token: oldToken } })).body).toEqual({ status: 'changed', email: 'ada@new.edu' })
    expect((await h.request('GET', '/api/auth/me', { token: session.accessToken })).body.email).toBe('ada@new.edu')
  })

  it('refuses an address another account uses', async () => {
    await signUpAndConfirm('taken@example.edu')
    await h.db.execute(sql`delete from rate_limits`)
    const session = await signUpAndConfirm()
    const result = await h.request('POST', '/api/auth/email', { token: session.accessToken, body: { email: 'Taken@example.edu' } })
    expect(result.status).toBe(409)
    expect(result.body.error.code).toBe('email_exists')
  })
})

describe('Google sign-in', () => {
  const profile = { sub: 'google-123', email: 'gia@example.edu', emailVerified: true }

  it('creates a confirmed account and hands back a one-time exchange code', async () => {
    const code = await completeGoogleSignIn(h, profile)
    const session = await h.request('POST', '/api/auth/exchange', { body: { code } })
    expect(session.status).toBe(200)
    expect(session.body.user).toMatchObject({ email: 'gia@example.edu', emailConfirmed: true, hasPassword: false, providers: ['google'] })
    expect((await h.request('POST', '/api/auth/exchange', { body: { code } })).status).toBe(400)
  })

  it('links to an existing confirmed account with the same email', async () => {
    const existing = await signUpAndConfirm('gia@example.edu')
    const session = await h.request('POST', '/api/auth/exchange', { body: { code: await completeGoogleSignIn(h, profile) } })
    expect(session.body.user.id).toBe(existing.user.id)
    expect(session.body.user.providers.sort()).toEqual(['email', 'google'])
  })

  it('drops the password of an unconfirmed account before linking it', async () => {
    await h.request('POST', '/api/auth/signup', { body: { email: 'gia@example.edu', password } })
    const session = await h.request('POST', '/api/auth/exchange', { body: { code: await completeGoogleSignIn(h, profile) } })
    expect(session.body.user).toMatchObject({ hasPassword: false, emailConfirmed: true })
    expect((await h.request('POST', '/api/auth/signin', { body: { email: 'gia@example.edu', password } })).status).toBe(400)
  })

  it('refuses unverified Google emails', async () => {
    await expect(completeGoogleSignIn(h, { ...profile, emailVerified: false })).rejects.toMatchObject({ code: 'google_email_unverified' })
  })

  it('only returns to allowed addresses', async () => {
    const google = createHarnessGoogle()
    const bad = await google.request('GET', `/api/auth/google/start?returnTo=${encodeURIComponent('https://evil.example/cb')}`)
    expect(bad.body.error.code).toBe('invalid_return_url')
    const web = await google.app.request(`/api/auth/google/start?returnTo=${encodeURIComponent('http://app.test/auth/callback')}`)
    expect(web.status).toBe(302)
    expect(web.headers.get('Location')).toMatch(/^https:\/\/accounts\.google\.com\//)
    const android = await google.app.request(`/api/auth/google/start?platform=android&returnTo=${encodeURIComponent('garden.pebble.android://auth/callback')}`)
    expect(android.status).toBe(302)
  })

  it('is unavailable without Google credentials', async () => {
    const result = await h.request('GET', `/api/auth/google/start?returnTo=${encodeURIComponent('http://app.test/x')}`)
    expect(result.status).toBe(503)
    expect(result.body.error.code).toBe('google_unavailable')
  })
})

function createHarnessGoogle() {
  // Same database and mailer as the harness; only the Google settings differ.
  const env = testEnv({ GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' })
  const app = createApp({ env, db: h.db, mailer: h.mailer, realtime: notifyOnly })
  const request = async (method: string, path: string) => {
    const response = await app.request(path, { method })
    return { status: response.status, body: await response.json() as { error: { code: string } } }
  }
  return { app, request }
}

describe('test harness', () => {
  it('creates a signed-in user without going through the sign-up flow', async () => {
    const user = await h.user()
    const me = await h.request('GET', '/api/auth/me', { token: user.token })
    expect(me.status).toBe(200)
    expect(me.body).toMatchObject({ id: user.id, email: user.email, emailConfirmed: true })
  })
})
