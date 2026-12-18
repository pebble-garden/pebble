import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { claimRequest, fingerprint, pruneIdempotencyKeys } from '../src/http/idempotency.js'
import { idempotencyKeys } from '../src/http/schema.js'
import { createHarness } from './harness.js'

const h = createHarness()
const requestId = '7d0d3c53-7f6e-4f2a-9d43-3f1f8f6f0001'

describe('fingerprint', () => {
  it('is the same for equal commands whatever the key order, and differs otherwise', () => {
    expect(fingerprint({ a: 1, b: { c: [1, 2], d: null } })).toBe(fingerprint({ b: { d: null, c: [1, 2] }, a: 1 }))
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }))
    expect(fingerprint({ a: [1, 2] })).not.toBe(fingerprint({ a: [2, 1] }))
    expect(fingerprint({ a: 1 })).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('claimRequest', () => {
  it('is new the first time and a replay when the same command comes again', async () => {
    const { id: userId } = await h.user()
    expect(await claimRequest(h.db, { userId, scope: 'garden', requestId, command: { buy: 'bench', at: [1, 2] } })).toBe('new')
    expect(await claimRequest(h.db, { userId, scope: 'garden', requestId, command: { at: [1, 2], buy: 'bench' } })).toBe('replay')
  })

  it('refuses the same id for a different command', async () => {
    const { id: userId } = await h.user()
    await claimRequest(h.db, { userId, scope: 'garden', requestId, command: { buy: 'bench' } })
    await expect(claimRequest(h.db, { userId, scope: 'garden', requestId, command: { buy: 'cafe' } }))
      .rejects.toMatchObject({ status: 409, code: 'request_conflict' })
  })

  it('keeps users and scopes apart', async () => {
    const [first, second] = [await h.user(), await h.user()]
    const command = { buy: 'bench' }
    expect(await claimRequest(h.db, { userId: first.id, scope: 'garden', requestId, command })).toBe('new')
    expect(await claimRequest(h.db, { userId: second.id, scope: 'garden', requestId, command })).toBe('new')
    expect(await claimRequest(h.db, { userId: first.id, scope: 'photos', requestId, command: { remove: 2 } })).toBe('new')
  })

  it('records nothing when the transaction that applied the command rolls back', async () => {
    const { id: userId } = await h.user()
    await expect(h.db.transaction(async tx => {
      await claimRequest(tx, { userId, scope: 'garden', requestId, command: { buy: 'bench' } })
      throw new Error('abort')
    })).rejects.toThrow('abort')
    expect(await claimRequest(h.db, { userId, scope: 'garden', requestId, command: { buy: 'bench' } })).toBe('new')
  })

  it('makes a concurrent repeat wait for the first, then see it as a replay', async () => {
    const { id: userId } = await h.user()
    const claim = { userId, scope: 'garden', requestId, command: { buy: 'bench' } }
    let finish!: () => void
    const applying = new Promise<void>(resolve => { finish = resolve })
    let claimed!: () => void
    const firstClaimed = new Promise<void>(resolve => { claimed = resolve })
    const first = h.db.transaction(async tx => {
      const outcome = await claimRequest(tx, claim)
      claimed()
      await applying
      return outcome
    })
    await firstClaimed
    const second = h.db.transaction(tx => claimRequest(tx, claim))
    await new Promise(resolve => setTimeout(resolve, 100))
    finish()
    expect(await Promise.all([first, second])).toEqual(['new', 'replay'])
  })
})

describe('pruneIdempotencyKeys', () => {
  it('deletes records older than 30 days and keeps the rest', async () => {
    const { id: userId } = await h.user()
    await claimRequest(h.db, { userId, scope: 'old', requestId, command: {} })
    await claimRequest(h.db, { userId, scope: 'recent', requestId, command: {} })
    await h.db.update(idempotencyKeys).set({ createdAt: sql`now() - interval '31 days'` }).where(eq(idempotencyKeys.scope, 'old'))
    await pruneIdempotencyKeys(h.db)
    expect((await h.db.select().from(idempotencyKeys)).map(row => row.scope)).toEqual(['recent'])
  })
})
