import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { BigintIdSchema, ErrorResponseSchema, PageQuerySchema, pageSchema, RevisionConflictDetailsSchema, TimestampSchema, UuidSchema } from '../../shared/api.js'
import { createApp } from '../src/app.js'
import { requireUser } from '../src/auth/middleware.js'
import { deleteUser } from '../src/auth/store.js'
import type { AppEnv } from '../src/context.js'
import type { Db } from '../src/db/index.js'
import { largerBody } from '../src/http/body-limit.js'
import { decodeCursor, pageOf } from '../src/http/pagination.js'
import { rateLimit } from '../src/http/rate-limit.js'
import { checkRevision } from '../src/http/revision.js'
import { body, query } from '../src/http/validate.js'
import { createHarness } from './harness.js'

const h = createHarness({ TRUST_PROXY_HOPS: '1' })

// A router as a module would write one, mounted like a module's.
const routes = new Hono<AppEnv>()
routes.post('/echo', async c => c.json({ bytes: (await c.req.text()).length }))
routes.post('/upload', largerBody(256 * 1024), async c => c.json({ bytes: (await c.req.text()).length }))
routes.post('/per-user', requireUser, rateLimit({ name: 'test.per-user', max: 2, windowSeconds: 60 }), c => c.body(null, 204))
routes.post('/per-address', rateLimit({ name: 'test.per-address', max: 2, windowSeconds: 60 }, 'ip'), c => c.body(null, 204))
routes.put('/thing', async c => {
  const { expectedRevision } = await body(c, z.object({ expectedRevision: z.number().int() }))
  checkRevision(4, expectedRevision)
  return c.json({ revision: 5 })
})
routes.get('/numbers', c => {
  const { cursor, limit = 2 } = query(c, PageQuerySchema)
  const after = cursor ? decodeCursor(cursor, z.object({ n: z.number().int() })).n : 0
  const rows = [1, 2, 3, 4, 5].filter(n => n > after).slice(0, limit + 1).map(n => ({ n }))
  return c.json(pageOf(rows, limit, row => ({ n: row.n })))
})
routes.get('/wire', c => c.json({ at: new Date('2026-01-02T03:04:05.678Z'), id: String(9007199254740993n) }))
h.app.route('/api/test', routes)

const post = (path: string, bytes: number) => h.app.request(path, { method: 'POST', body: 'x'.repeat(bytes) })

describe('request bodies', () => {
  it('are limited to 64 KiB by default', async () => {
    expect((await post('/api/test/echo', 64 * 1024)).status).toBe(200)
    const refused = await post('/api/test/echo', 64 * 1024 + 1)
    expect(refused.status).toBe(413)
    expect(ErrorResponseSchema.parse(await refused.json()).error.code).toBe('payload_too_large')
  })

  it('may be larger on a route that says so, up to what it says', async () => {
    const accepted = await post('/api/test/upload', 200 * 1024)
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual({ bytes: 200 * 1024 })
    expect((await post('/api/test/upload', 256 * 1024 + 1)).status).toBe(413)
  })

  it('stay limited on the routes next to one that raised its limit', async () => {
    expect((await post('/api/test/echo', 200 * 1024)).status).toBe(413)
  })
})

describe('rateLimit', () => {
  it('counts per signed-in user', async () => {
    const [first, second] = [await h.user(), await h.user()]
    expect((await h.request('POST', '/api/test/per-user', { token: first.token })).status).toBe(204)
    expect((await h.request('POST', '/api/test/per-user', { token: first.token })).status).toBe(204)
    const refused = await h.request('POST', '/api/test/per-user', { token: first.token })
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatchObject({ code: 'rate_limited', details: { retryAfterSeconds: expect.any(Number) } })
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await h.request('POST', '/api/test/per-user', { token: second.token })).status).toBe(204)
  })

  it('does not count a request that is refused for having no session', async () => {
    for (let attempt = 0; attempt < 3; attempt++) expect((await h.request('POST', '/api/test/per-user')).status).toBe(401)
    const { token } = await h.user()
    expect((await h.request('POST', '/api/test/per-user', { token })).status).toBe(204)
  })

  it('counts per client address when asked to', async () => {
    const from = (address: string) => h.request('POST', '/api/test/per-address', { headers: { 'X-Forwarded-For': address } })
    expect((await from('203.0.113.1')).status).toBe(204)
    expect((await from('203.0.113.1')).status).toBe(204)
    expect((await from('203.0.113.1')).status).toBe(429)
    expect((await from('203.0.113.2')).status).toBe(204)
  })
})

describe('checkRevision', () => {
  it('lets a write through when the client saw the current revision', async () => {
    const response = await h.request('PUT', '/api/test/thing', { body: { expectedRevision: 4 } })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ revision: 5 })
  })

  it('answers 409 with the current revision when the client is behind', async () => {
    const response = await h.request('PUT', '/api/test/thing', { body: { expectedRevision: 3 } })
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('revision_conflict')
    expect(RevisionConflictDetailsSchema.parse(response.body.error.details)).toEqual({ revision: 4 })
  })
})

describe('pagination', () => {
  const Page = pageSchema(z.object({ n: z.number() }))

  it('walks a list page by page until nextCursor is null', async () => {
    const seen: number[] = []
    let path = '/api/test/numbers'
    for (let pages = 0; pages < 10; pages++) {
      const page = Page.parse((await h.request('GET', path)).body)
      seen.push(...page.items.map(item => item.n))
      if (page.nextCursor === null) break
      expect(page.items).toHaveLength(2)
      path = `/api/test/numbers?cursor=${encodeURIComponent(page.nextCursor)}`
    }
    expect(seen).toEqual([1, 2, 3, 4, 5])
  })

  it('honours limit, and ends a list that fits exactly with a null cursor', async () => {
    expect(Page.parse((await h.request('GET', '/api/test/numbers?limit=5')).body)).toEqual({ items: [1, 2, 3, 4, 5].map(n => ({ n })), nextCursor: null })
  })

  it('refuses a cursor it did not issue and a limit out of range', async () => {
    const forged = await h.request('GET', '/api/test/numbers?cursor=not-a-cursor')
    expect(forged.status).toBe(400)
    expect(forged.body.error.code).toBe('invalid_cursor')
    const wrongShape = await h.request('GET', `/api/test/numbers?cursor=${Buffer.from('{"n":"1"}').toString('base64url')}`)
    expect(wrongShape.body.error.code).toBe('invalid_cursor')
    const tooMany = await h.request('GET', '/api/test/numbers?limit=101')
    expect(tooMany.status).toBe(400)
    expect(tooMany.body.error.code).toBe('invalid_request')
  })
})

describe('values on the wire', () => {
  it('writes a Date as ISO 8601 in UTC and a bigint id as a decimal string', async () => {
    const { body: wire } = await h.request('GET', '/api/test/wire')
    expect(wire).toEqual({ at: '2026-01-02T03:04:05.678Z', id: '9007199254740993' })
    expect(TimestampSchema.safeParse(wire.at).success).toBe(true)
    expect(BigintIdSchema.safeParse(wire.id).success).toBe(true)
    expect(TimestampSchema.safeParse('2026-01-02T03:04:05+01:00').success).toBe(false)
    expect(BigintIdSchema.safeParse('007').success).toBe(false)
  })

  it('reads a uuid in lower case and refuses what is not one', () => {
    expect(UuidSchema.parse('7D0D3C53-7F6E-4F2A-9D43-3F1F8F6F0001')).toBe('7d0d3c53-7f6e-4f2a-9d43-3f1f8f6f0001')
    expect(UuidSchema.safeParse('7d0d3c53').success).toBe(false)
  })
})

describe('a request whose account is deleted while it runs', () => {
  /** The app, with every transaction opened by a request run after `before`. */
  const appWith = (before: () => Promise<void>) => createApp({
    ...h.deps,
    db: new Proxy(h.deps.db, {
      get(db, key) {
        if (key === 'transaction') return async (...args: Parameters<Db['transaction']>) => { await before(); return db.transaction(...args) }
        const value = Reflect.get(db, key, db) as unknown
        return typeof value === 'function' ? value.bind(db) : value
      },
    }),
  })
  const send = async (app: ReturnType<typeof createApp>, token: string, method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() as unknown }
  }

  it('answers 401, as the next request would, in any module', async () => {
    for (const [path, read] of [['/api/settings', 'settings'], ['/api/profile/details', 'facts']] as const) {
      const user = await h.user()
      const current = await h.request('GET', path, { token: user.token })
      const write = { expectedRevision: 0, [read]: current.body[read] }
      const answer = await send(appWith(() => deleteUser(h.db, user.id)), user.token, 'PUT', path, write)
      expect(answer).toEqual({ status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue.' } } })
      expect((await h.request('GET', path, { token: user.token })).status).toBe(401)
    }
  })

  it('leaves any other foreign-key failure an internal error', async () => {
    const user = await h.user()
    const current = await h.request('GET', '/api/settings', { token: user.token })
    const failing = appWith(async () => { throw new Error('insert failed', { cause: Object.assign(new Error('fk'), { code: '23503' }) }) })
    const answer = await send(failing, user.token, 'PUT', '/api/settings', { expectedRevision: 0, settings: current.body.settings })
    expect(answer).toEqual({ status: 500, body: { error: { code: 'internal_error', message: 'Something went wrong. Please try again.' } } })
  })
})
