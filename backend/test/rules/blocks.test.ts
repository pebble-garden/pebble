import { and, ne } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { profiles } from '../../src/profile/schema.js'
import { isBlocked, notBlocked } from '../../src/rules/blocks.js'
import { createFixtures } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

describe('blocks', () => {
  it('cut both ways, whoever placed the block', async () => {
    const [blocker, blocked, bystander] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.block(blocker, blocked)
    expect(await isBlocked(h.db, blocker.id, blocked.id)).toBe(true)
    expect(await isBlocked(h.db, blocked.id, blocker.id)).toBe(true)
    expect(await isBlocked(h.db, blocker.id, bystander.id)).toBe(false)
    expect(await isBlocked(h.db, bystander.id, blocked.id)).toBe(false)
  })

  it('filter a listing for the blocker and for the blocked alike', async () => {
    const [blocker, blocked, bystander] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.block(blocker, blocked)
    const seenBy = async (viewerId: string) => (await h.db.select({ id: profiles.userId }).from(profiles)
      .where(and(ne(profiles.userId, viewerId), notBlocked(viewerId, profiles.userId)))).map(row => row.id).sort()
    expect(await seenBy(blocker.id)).toEqual([bystander.id])
    expect(await seenBy(blocked.id)).toEqual([bystander.id])
    expect(await seenBy(bystander.id)).toEqual([blocker.id, blocked.id].sort())
  })
})
