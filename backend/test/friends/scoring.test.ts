import { describe, expect, it } from 'vitest'
import { friendsConfig, friendshipGoalScore, rankFriendsPool, reciprocalDistanceScore, type FriendsCandidate, type FriendsSignals } from '../../src/friends/scoring.js'

const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const signals: FriendsSignals = { interests: ['Coffee', 'Boardgames', 'Sculpture'], goals: ['Study buddies'], intervals: [{ start: '2026-10-28T17:00:00Z', end: '2026-10-28T19:00:00Z' }] }
const candidate = (n: number, changes: Partial<FriendsCandidate> = {}): FriendsCandidate => ({ ...signals, id: id(n), distanceMiles: 1, viewerRadiusMiles: 10, candidateRadiusMiles: 10, ...changes })
const candidates = (count: number) => Array.from({ length: count }, (_, n) => candidate(n + 1))

describe('the Friends weights', () => {
  it('are the published ones and add up to one', () => {
    expect(friendsConfig).toMatchObject({
      version: 'friends-rules-v1', weights: { interests: 0.40, availability: 0.35, goals: 0.15, distance: 0.10 }, neutral: 0.5,
      maxCandidates: 100, maxProjectionCandidates: 30, usableOverlapMinutes: 60, overlapCapMinutes: 240,
    })
    expect(Object.values(friendsConfig.weights).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1)
  })
})

describe('ranking a Friends pool', () => {
  it('weighs interests, availability, goals and distance', () => {
    const ranked = rankFriendsPool(signals, candidates(3))
    // Two shared hours are half of the four-hour cap; one mile of ten leaves 0.9 on both sides.
    expect(ranked[0]!.components).toEqual({ interests: 1, availability: 0.5, goals: 1, distance: 0.9 })
    expect(ranked[0]!.score).toBeCloseTo(0.4 + 0.35 * 0.5 + 0.15 + 0.10 * 0.9)
  })

  it('orders equal scores by id, whatever order the pool came in', () => {
    const ranked = rankFriendsPool(signals, candidates(3))
    expect(ranked.map(item => item.id)).toEqual([id(1), id(2), id(3)])
    expect(rankFriendsPool(signals, candidates(3).reverse())).toEqual(ranked)
  })

  it('puts the better score first', () => {
    const ranked = rankFriendsPool(signals, [candidate(1, { interests: ['Ceramics'] }), candidate(2)])
    expect(ranked.map(item => item.id)).toEqual([id(2), id(1)])
  })

  it('keeps people who share nothing, at the bottom rather than out', () => {
    const [only] = rankFriendsPool(signals, [candidate(1, { interests: ['Other'], goals: ['Other goal'], intervals: [] })])
    expect(only!.components).toEqual({ interests: 0, goals: 0, availability: 0, distance: 0.9 })
    expect(only!.score).toBeCloseTo(0.09)
  })

  it('matches one custom interest through its alias, and scores an unrelated one zero', () => {
    const ranked = rankFriendsPool({ ...signals, interests: ['sci-fi'] }, [candidate(1, { interests: ['Science fiction'] }), candidate(2, { interests: ['Ceramics'] })])
    expect(ranked).toHaveLength(2)
    expect(ranked[0]!.components.interests).toBe(1)
    expect(ranked[1]!.components.interests).toBe(0)
    expect(ranked[0]!.score - ranked[1]!.score).toBeCloseTo(0.4)
  })

  it('counts an interest once however many of its spellings a person lists', () => {
    const [only] = rankFriendsPool(signals, [candidate(1, { interests: ['Coffee', 'Board games', 'Board-games', 'Sculpture'] })])
    expect(only!.components.interests).toBe(1)
  })

  it('scores what cannot be compared as neutral', () => {
    const [only] = rankFriendsPool({ interests: [], goals: [], intervals: null }, [candidate(1, { interests: [] })])
    expect(only!.components).toMatchObject({ interests: 0.5, availability: 0.5, goals: 0.5 })
    const [noSchedule] = rankFriendsPool(signals, [candidate(1, { intervals: null })])
    expect(noSchedule!.components.availability).toBe(0.5)
  })

  it('keeps every score between 0 and 1', () => {
    for (const distanceMiles of [0, 5, 10]) for (const intervals of [null, [], signals.intervals]) {
      const [result] = rankFriendsPool(signals, [candidate(1, { distanceMiles, intervals })])
      expect(Number.isFinite(result!.score)).toBe(true)
      expect(result!.score).toBeGreaterThanOrEqual(0)
      expect(result!.score).toBeLessThanOrEqual(1)
    }
  })

  it('returns only an id, a score and its parts', () => {
    const [only] = rankFriendsPool(signals, candidates(1))
    expect(Object.keys(only!).sort()).toEqual(['components', 'id', 'score'])
  })
})

describe('how far two people\'s Friends goals agree', () => {
  it('compares goals after trimming, collapsing spaces and lower-casing', () => {
    expect(friendshipGoalScore(['Study buddies', 'Activity partners'], [' STUDY   BUDDIES '])).toBeCloseTo(Math.sqrt(0.5))
    expect(friendshipGoalScore(['Study buddies'], ['study buddies'])).toBe(1)
  })

  it('matches nothing by resemblance, and does not use the interest aliases', () => {
    expect(friendshipGoalScore(['Study buddies'], ['Study partners'])).toBe(0)
    expect(friendshipGoalScore(['sci-fi'], ['science fiction'])).toBe(0)
    expect(friendshipGoalScore(['constructor'], ['Coffee'])).toBe(0)
  })

  it('is unknown when either has no goals', () => {
    expect(friendshipGoalScore([], ['Study buddies'])).toBeNull()
    expect(friendshipGoalScore(['Study buddies'], [])).toBeNull()
    expect(friendshipGoalScore(['   '], ['Study buddies'])).toBeNull()
  })
})

describe('how close two search areas are', () => {
  it('is 1 on the same spot and 0 at the edge of either radius', () => {
    expect(reciprocalDistanceScore(0, 10, 25)).toBe(1)
    expect(reciprocalDistanceScore(10, 10, 25)).toBe(0)
    expect(reciprocalDistanceScore(10, 25, 10)).toBe(0)
  })

  it('combines how far it is for each of the two', () => {
    expect(reciprocalDistanceScore(1, 10, 10)).toBeCloseTo(0.9)
    expect(reciprocalDistanceScore(5, 10, 20)).toBeCloseTo(Math.sqrt(0.5 * 0.75))
  })

  it('is 0 rather than negative beyond a radius', () => {
    expect(reciprocalDistanceScore(10.0000001, 10, 10)).toBe(0)
  })
})
