import { interestSimilarity, normalizedInterest } from '../../../shared/interests.js'
import { continuousAvailabilityScore, type Interval } from '../schedule/availability.js'

// How Friends orders the people it may show someone. The scores are starting guesses, not
// measured probabilities: any change to a number here gets a new version.
export const friendsConfig = Object.freeze({
  version: 'friends-rules-v1',
  weights: Object.freeze({ interests: 0.40, availability: 0.35, goals: 0.15, distance: 0.10 }),
  // What a part scores when it cannot be compared, such as neither person having any goals.
  neutral: 0.5,
  // How many of the nearest candidates are scored.
  maxCandidates: 100,
  // How many of the best-scored are considered for one batch of cards.
  maxProjectionCandidates: 30,
  usableOverlapMinutes: 60,
  overlapCapMinutes: 240,
})

/** What Friends scores a person by. Nothing else about them takes part in the order. */
export interface FriendsSignals {
  interests: readonly string[]
  goals: readonly string[]
  intervals: readonly Interval[] | null
}

export interface FriendsCandidate extends FriendsSignals {
  id: string
  distanceMiles: number
  viewerRadiusMiles: number
  candidateRadiusMiles: number
}

/**
 * How close two search areas are, judged against both people's radius: 1 on the same spot,
 * 0 at the edge of either radius.
 */
export function reciprocalDistanceScore(distanceMiles: number, radiusA: number, radiusB: number) {
  return Math.sqrt(Math.max(0, 1 - distanceMiles / radiusA) * Math.max(0, 1 - distanceMiles / radiusB))
}

/**
 * How far two people's Friends goals agree, from 0 to 1; null when either has none. Goals are
 * the same when they match after trimming, collapsing spaces and lower-casing; nothing is
 * matched by resemblance.
 */
export function friendshipGoalScore(a: readonly string[], b: readonly string[]): number | null {
  const left = new Set(a.map(normalizedInterest).filter(Boolean)), right = new Set(b.map(normalizedInterest).filter(Boolean))
  if (!left.size || !right.size) return null
  const common = [...left].filter(goal => right.has(goal)).length
  return Math.sqrt(common / left.size * (common / right.size))
}

/** The candidates with their scores, best first; equal scores are ordered by id. */
export function rankFriendsPool(viewer: FriendsSignals, candidates: readonly FriendsCandidate[]) {
  return candidates.map(candidate => {
    const interests = interestSimilarity(viewer.interests, candidate.interests)
    const availability = continuousAvailabilityScore(viewer.intervals, candidate.intervals, friendsConfig.usableOverlapMinutes, friendsConfig.overlapCapMinutes)
    const components = {
      interests: interests.score ?? friendsConfig.neutral,
      availability: availability.score ?? friendsConfig.neutral,
      goals: friendshipGoalScore(viewer.goals, candidate.goals) ?? friendsConfig.neutral,
      distance: reciprocalDistanceScore(candidate.distanceMiles, candidate.viewerRadiusMiles, candidate.candidateRadiusMiles),
    }
    const score = (Object.keys(components) as (keyof typeof components)[])
      .reduce((sum, component) => sum + components[component] * friendsConfig.weights[component], 0)
    return { id: candidate.id, score, components }
  }).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
