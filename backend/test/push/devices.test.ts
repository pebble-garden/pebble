import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { pushDevices } from '../../src/push/schema.js'
import { MAX_DEVICES } from '../../src/push/service.js'
import { createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

// The harness sets no push service account, so every test here also shows that devices register
// and are forgotten while nothing can be sent.
const h = createHarness()
const f = createFixtures(h)

const TOKEN = 'fcm-token-0123456789-abcdefghij'
const INVALID = { code: 'invalid_request', message: 'Some fields are missing or invalid.' }

const register = (user: TestUser, body: unknown = { token: TOKEN, platform: 'android' }) => h.request('POST', '/api/push/devices', { token: user.token, body })
const remove = (user: TestUser, body: unknown = { token: TOKEN }) => h.request('DELETE', '/api/push/devices', { token: user.token, body })
const devices = () => h.db.select().from(pushDevices).orderBy(pushDevices.token)
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000)

describe('POST /api/push/devices', () => {
  it('registers a device for the signed-in user', async () => {
    const user = await f.onboarded()

    const answer = await register(user)

    expect(answer.status).toBe(204)
    expect(answer.body).toBeNull()
    expect(await devices()).toMatchObject([{ token: TOKEN, userId: user.id, platform: 'android' }])
  })

  it('takes an iPhone as well', async () => {
    const user = await f.onboarded()
    expect((await register(user, { token: TOKEN, platform: 'ios' })).status).toBe(204)
    expect(await devices()).toMatchObject([{ token: TOKEN, userId: user.id, platform: 'ios' }])
  })

  it('notes that a registered device is still in use', async () => {
    const user = await f.onboarded()
    await h.db.insert(pushDevices).values({ token: TOKEN, userId: user.id, createdAt: minutesAgo(90), lastSeenAt: minutesAgo(90) })

    expect((await register(user)).status).toBe(204)

    const [device, ...others] = await devices()
    expect(others).toEqual([])
    expect(device!.createdAt.getTime()).toBeLessThan(minutesAgo(60).getTime())
    expect(device!.lastSeenAt.getTime()).toBeGreaterThan(minutesAgo(1).getTime())
  })

  it('moves a token to the account that registered it last', async () => {
    const [first, second] = [await f.onboarded(), await f.onboarded()]
    await register(first)

    expect((await register(second)).status).toBe(204)

    expect(await devices()).toMatchObject([{ token: TOKEN, userId: second.id }])
  })

  it('keeps the ten devices an account used most recently', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    const older = Array.from({ length: MAX_DEVICES }, (_, index) => ({ token: `older-device-token-${String(index).padStart(2, '0')}`, userId: user.id, lastSeenAt: minutesAgo(100 - index) }))
    await h.db.insert(pushDevices).values(older)
    const theirs = await f.device(other)

    expect((await register(user)).status).toBe(204)

    const mine = (await devices()).filter(device => device.userId === user.id).map(device => device.token)
    expect(mine).toHaveLength(MAX_DEVICES)
    expect(mine).toContain(TOKEN)
    expect(mine).not.toContain('older-device-token-00')
    expect(mine).toContain('older-device-token-01')
    expect((await devices()).map(device => device.token)).toContain(theirs)
  })

  it('needs a session', async () => {
    const answer = await h.request('POST', '/api/push/devices', { body: { token: TOKEN, platform: 'android' } })
    expect(answer.status).toBe(401)
    expect(answer.body.error.code).toBe('unauthenticated')
    expect(await devices()).toEqual([])
  })

  it('refuses a body that is not a registration', async () => {
    const user = await f.onboarded()
    const refused = [
      { token: 'short', platform: 'android' },
      { token: 'x'.repeat(4097), platform: 'android' },
      { token: TOKEN },
      { token: TOKEN, platform: 'web' },
      { platform: 'android' },
      { token: TOKEN, platform: 'android', userId: crypto.randomUUID() },
    ]
    for (const body of refused) {
      const answer = await register(user, body)
      expect(answer.status).toBe(400)
      expect(answer.body.error).toMatchObject(INVALID)
    }
    expect(await devices()).toEqual([])
  })

  it('takes the longest token the push service may give', async () => {
    const user = await f.onboarded()
    expect((await register(user, { token: 'x'.repeat(4096), platform: 'android' })).status).toBe(204)
    expect((await register(user, { token: 'y'.repeat(20), platform: 'android' })).status).toBe(204)
    expect(await devices()).toHaveLength(2)
  })
})

describe('DELETE /api/push/devices', () => {
  it('forgets the device of the signed-in user', async () => {
    const user = await f.onboarded()
    await register(user)
    const kept = await f.device(user)

    const answer = await remove(user)

    expect(answer.status).toBe(204)
    expect(answer.body).toBeNull()
    expect((await devices()).map(device => device.token)).toEqual([kept])
  })

  it('leaves a device registered to someone else alone', async () => {
    const [owner, other] = [await f.onboarded(), await f.onboarded()]
    await register(owner)

    expect((await remove(other)).status).toBe(204)

    expect(await devices()).toMatchObject([{ token: TOKEN, userId: owner.id }])
  })

  it('succeeds when the device is already gone', async () => {
    const user = await f.onboarded()
    expect((await remove(user)).status).toBe(204)
  })

  it('needs a session', async () => {
    const user = await f.onboarded()
    await register(user)

    const answer = await h.request('DELETE', '/api/push/devices', { body: { token: TOKEN } })

    expect(answer.status).toBe(401)
    expect(await devices()).toHaveLength(1)
  })

  it('refuses a body that names no device', async () => {
    const user = await f.onboarded()
    await register(user)
    for (const body of [{}, { token: 'short' }, { token: TOKEN, userId: user.id }]) {
      const answer = await remove(user, body)
      expect(answer.status).toBe(400)
      expect(answer.body.error).toMatchObject(INVALID)
    }
    expect(await devices()).toHaveLength(1)
  })
})

describe('the limit on device requests', () => {
  it('allows sixty in fifteen minutes per user, registrations and removals together', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    for (let sent = 0; sent < 30; sent++) {
      expect((await register(user)).status).toBe(204)
      expect((await remove(user)).status).toBe(204)
    }

    const refused = await register(user)

    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('rate_limited')
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await remove(user)).status).toBe(429)
    expect(await h.db.select().from(pushDevices).where(eq(pushDevices.userId, user.id))).toEqual([])
    expect((await register(other)).status).toBe(204)
  })
})
