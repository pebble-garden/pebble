import { sql, type SQL } from 'drizzle-orm'
import { expect, it } from 'vitest'
import type { Queryable } from '../../src/db/index.js'
import { scoringPool, type DiscoveryRules } from '../../src/friends/discovery.js'
import { datingEligible, datingPairAllowed } from '../../src/rules/dating.js'
import { friendsEligible, friendsPairAllowed } from '../../src/rules/friends.js'
import { createFixtures } from '../fixtures.js'
import { createHarness } from '../harness.js'
import { crowd } from './crowd.js'

const h = createHarness()
const f = createFixtures(h)

// The pool statement has to work outwards from the viewer: the search areas in range, their
// owners, then the mode's rule for each owner. A plan that starts anywhere else gives the same
// answer, so no other test notices it, and pairs every person with every area in range first;
// with a few thousand people that takes minutes. The pages a statement reads tell the two
// apart without timing anything: about ten per person in range against thousands.

const PEOPLE = 2000

/** Runs the pool statement under `explain analyze` and returns how many pages it read. */
async function pagesRead(rules: DiscoveryRules, viewerId: string) {
  let pages = 0
  const explaining = {
    execute: async (statement: SQL) => {
      const { rows } = await h.db.execute<{ 'QUERY PLAN': [{ Plan: Record<string, number> }] }>(sql`explain (analyze, buffers, format json) ${statement}`)
      const plan = rows[0]!['QUERY PLAN'][0].Plan
      pages += plan['Shared Hit Blocks']! + plan['Shared Read Blocks']!
      return { rows: [] }
    },
  } as unknown as Queryable
  await scoringPool(explaining, rules, { viewerId, excludedIds: [], maxCandidates: 100, signals: () => sql`'{}'::jsonb` })
  return pages
}

it.each([
  ['friends', { mode: 'friends', takesPart: friendsEligible, pairAllowed: friendsPairAllowed }],
  ['dating', { mode: 'dating', takesPart: datingEligible, pairAllowed: datingPairAllowed }],
] as const)('reads a bounded part of the database per person in range in %s', async (mode, rules) => {
  const viewer = mode === 'friends' ? await f.friend() : await f.dater()
  await crowd(h, mode, PEOPLE)
  await h.db.execute(sql`analyze`)

  const pages = await pagesRead(rules, viewer.id)

  expect(pages).toBeGreaterThan(PEOPLE)
  expect(pages).toBeLessThan(100 * PEOPLE)
}, 60_000)
