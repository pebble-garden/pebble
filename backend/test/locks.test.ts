import { describe, expect, it } from 'vitest'
import type { Tx } from '../src/db/index.js'
import { lockPair, lockUsers } from '../src/db/locks.js'
import { createHarness } from './harness.js'

const h = createHarness()

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'

/**
 * Holds `first` in one transaction, then starts `second` in another, and reports whether
 * `second` had to wait for the first transaction to end.
 */
async function waits(first: (tx: Tx) => Promise<void>, second: (tx: Tx) => Promise<void>) {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let locked!: () => void
  const firstLocked = new Promise<void>(resolve => { locked = resolve })
  const holder = h.db.transaction(async tx => {
    await first(tx)
    locked()
    await held
  })
  await firstLocked

  let acquired = false
  const waiter = h.db.transaction(async tx => {
    await second(tx)
    acquired = true
  })
  await new Promise(resolve => setTimeout(resolve, 150))
  const waited = !acquired
  release()
  await Promise.all([holder, waiter])
  expect(acquired).toBe(true)
  return waited
}

describe('lockPair', () => {
  it('makes a second transaction on the same pair wait, whichever way round the pair is given', async () => {
    expect(await waits(tx => lockPair(tx, A, B), tx => lockPair(tx, B, A))).toBe(true)
  })

  it('lets transactions on different pairs run together', async () => {
    expect(await waits(tx => lockPair(tx, A, B), tx => lockPair(tx, A, C))).toBe(false)
  })

  it('is free to ask for again', async () => {
    await h.db.transaction(async tx => {
      await lockPair(tx, A, B)
      await lockPair(tx, B, A)
    })
  })

  it('refuses a second pair in the same transaction', async () => {
    await expect(h.db.transaction(async tx => {
      await lockPair(tx, A, B)
      await lockPair(tx, A, C)
    })).rejects.toThrow('one pair of users only')
  })

  it('refuses to come after a user lock', async () => {
    await expect(h.db.transaction(async tx => {
      await lockUsers(tx, A)
      await lockPair(tx, A, B)
    })).rejects.toThrow('lock the pair before any user')
  })
})

describe('lockUsers', () => {
  it('makes a second transaction on the same user wait', async () => {
    expect(await waits(tx => lockUsers(tx, A), tx => lockUsers(tx, B, A))).toBe(true)
  })

  it('lets transactions on different users run together', async () => {
    expect(await waits(tx => lockUsers(tx, A), tx => lockUsers(tx, B, C))).toBe(false)
  })

  it('does not get in the way of a pair lock on the same users', async () => {
    expect(await waits(tx => lockPair(tx, A, B), tx => lockUsers(tx, A, B))).toBe(false)
  })

  it('may follow the pair lock, and is free to ask for again', async () => {
    await h.db.transaction(async tx => {
      await lockPair(tx, A, B)
      await lockUsers(tx, B, A)
      await lockUsers(tx, A)
      await lockUsers(tx, A, B)
    })
  })

  it('refuses a user who was not named in the first call', async () => {
    await expect(h.db.transaction(async tx => {
      await lockUsers(tx, A)
      await lockUsers(tx, A, B)
    })).rejects.toThrow('every user the transaction needs in one call')
  })
})
