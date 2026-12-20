import { describe, expect, it } from 'vitest'
import { interestSimilarity } from '../../../shared/interests.js'
import { datingConfig, intentionScore, rankDatingPool, type DatingCandidate, type DatingSignals } from '../../src/dating/scoring.js'

const one = 'a0000000-0000-4000-8000-000000000002'
const two = 'a0000000-0000-4000-8000-000000000003'
const signals: DatingSignals = { interests: ['Coffee', 'Board games', 'Hiking'], intention: 'Long-term relationship', intervals: [{ start: '2026-10-28T17:00:00Z', end: '2026-10-28T19:00:00Z' }] }
const candidate = (id: string, changes: Partial<DatingCandidate> = {}): DatingCandidate => ({ ...signals, id, distanceMiles: 1, viewerRadiusMiles: 10, candidateRadiusMiles: 10, ...changes })

describe('the Dating weights', () => {
  it('are the published ones and add up to one', () => {
    expect(datingConfig).toMatchObject({
      version: 'dating-rules-v1', weights: { intention: 0.35, interests: 0.30, availability: 0.20, distance: 0.15 }, neutral: 0.5,
      maxCandidates: 100, maxProjectionCandidates: 21, usableOverlapMinutes: 60, overlapCapMinutes: 240,
    })
    expect(Object.values(datingConfig.weights).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1)
  })
})

describe('ranking a Dating pool', () => {
  it('weighs intention, interests, availability and distance', () => {
    const ranked = rankDatingPool(signals, [candidate(one), candidate(two, { interests: ['Unrelated'], distanceMiles: 10, intervals: [] })])
    expect(ranked[0]!.id).toBe(one)
    expect(ranked[0]!.components).toEqual({ intention: 1, interests: 1, availability: 0.5, distance: 0.9 })
    expect(ranked[0]!.score).toBeCloseTo(0.35 + 0.30 + 0.20 * 0.5 + 0.15 * 0.9)
    expect(ranked[1]!.components).toEqual({ intention: 1, interests: 0, availability: 0, distance: 0 })
    expect(ranked[1]!.score).toBeCloseTo(0.35)
  })

  it('orders equal scores by id, whatever order the pool came in', () => {
    const ranked = rankDatingPool(signals, [candidate(two), candidate(one)])
    expect(ranked.map(item => item.id)).toEqual([one, two])
    expect(rankDatingPool(signals, [candidate(one), candidate(two)])).toEqual(ranked)
  })

  it('matches one custom interest through its alias, and scores an unrelated one zero', () => {
    const ranked = rankDatingPool({ ...signals, interests: ['sci-fi'] }, [candidate(one, { interests: ['Science fiction'] }), candidate(two, { interests: ['Ceramics'] })])
    expect(ranked).toHaveLength(2)
    expect(ranked[0]!.components.interests).toBe(1)
    expect(ranked[1]!.components.interests).toBe(0)
    expect(ranked[0]!.score - ranked[1]!.score).toBeCloseTo(0.3)
  })

  it('scores what cannot be compared as neutral', () => {
    const [noSchedule] = rankDatingPool({ ...signals, intervals: null }, [candidate(one)])
    expect(noSchedule!.components.availability).toBe(0.5)
    const [undecided] = rankDatingPool({ ...signals, intention: 'Still figuring it out' }, [candidate(one)])
    expect(undecided!.components.intention).toBe(0.5)
    const [noInterests] = rankDatingPool({ ...signals, interests: [] }, [candidate(one, { interests: [] })])
    expect(noInterests!.components.interests).toBe(0.5)
  })

  it('keeps every score between 0 and 1', () => {
    for (const item of rankDatingPool(signals, [candidate(one), candidate(two, { interests: ['Unrelated'], distanceMiles: 10, intervals: [], intention: 'Something casual' })])) {
      expect(item.score).toBeGreaterThanOrEqual(0)
      expect(item.score).toBeLessThanOrEqual(1)
    }
  })

  it('returns only an id, a score and its parts', () => {
    const [only] = rankDatingPool(signals, [candidate(one)])
    expect(Object.keys(only!).sort()).toEqual(['components', 'id', 'score'])
  })
})

describe('how far what two people are looking for agrees', () => {
  it('is 1 for the same answer and 0 for answers with nothing in common', () => {
    expect(intentionScore('Long-term relationship', 'Long-term relationship')).toBe(1)
    expect(intentionScore('Long-term relationship', 'Something casual')).toBe(0)
  })

  it('is partial, and the same both ways, when one is open to more than the other', () => {
    expect(intentionScore('Long-term relationship', 'Long-term, open to short')).toBeCloseTo(Math.sqrt(0.5))
    expect(intentionScore('Long-term, open to short', 'Long-term relationship')).toBeCloseTo(Math.sqrt(0.5))
    expect(intentionScore('Something casual', 'Short-term, open to long')).toBeCloseTo(Math.sqrt(0.5))
    expect(intentionScore('Long-term, open to short', 'Short-term, open to long')).toBe(1)
  })

  it('is unknown for someone still figuring it out or who has not said', () => {
    expect(intentionScore('Still figuring it out', 'Long-term relationship')).toBeNull()
    expect(intentionScore('Long-term relationship', '')).toBeNull()
    expect(intentionScore('constructor', 'Long-term relationship')).toBeNull()
  })
})

describe('how alike two people\'s interests are', () => {
  it('matches spellings of one interest once, and nothing by resemblance or by being a wider topic', () => {
    expect(interestSimilarity([' Boardgames ', 'BOARD GAMES', '  Ceramic   sculpture '], ['board-games', 'ceramic sculpture'])).toEqual({ score: 1, sharedCount: 2 })
    expect(interestSimilarity(['Hiking'], ['Hikng'])).toEqual({ score: 0, sharedCount: 0 })
    expect(interestSimilarity(['Science fiction'], ['Fiction'])).toEqual({ score: 0, sharedCount: 0 })
    expect(interestSimilarity(['Café'], ['Café'])).toEqual({ score: 1, sharedCount: 1 })
    expect(interestSimilarity([], [])).toEqual({ score: null, sharedCount: 0 })
  })
})
