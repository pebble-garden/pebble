import { interestSimilarity } from '../../../shared/interests.js'
import { reciprocalDistanceScore } from '../friends/scoring.js'
import { continuousAvailabilityScore, type Interval } from '../schedule/availability.js'

// How Dating orders the people it may show someone. The scores are starting guesses, not
// measured probabilities: any change to a number here gets a new version.
export const datingConfig = Object.freeze({
  version: 'dating-rules-v1',
  weights: Object.freeze({ intention: 0.35, interests: 0.30, availability: 0.20, distance: 0.15 }),
  // What a part scores when it cannot be compared, such as one person still figuring out what they want.
  neutral: 0.5,
  // How many of the nearest candidates are scored.
  maxCandidates: 100,
  // How many of the best-scored are considered for one batch of cards: seven rounds of three.
  maxProjectionCandidates: 21,
  usableOverlapMinutes: 60,
  overlapCapMinutes: 240,
})

/** What Dating scores a person by. Nothing else about them takes part in the order. */
export interface DatingSignals {
  interests: readonly string[]
  /** What the person is looking for, as saved on their Dating profile. */
  intention: string
  intervals: readonly Interval[] | null
}

export interface DatingCandidate extends DatingSignals {
  id: string
  distanceMiles: number
  viewerRadiusMiles: number
  candidateRadiusMiles: number
}

// What each answer says the person is open to. It reads only the answer itself, never their
// sexuality, relationship style or bio.
const intentions = new Map<string, readonly string[]>([
  ['Long-term relationship', ['long']],
  ['Long-term, open to short', ['long', 'short']],
  ['Short-term, open to long', ['long', 'short']],
  ['Something casual', ['short']],
])

/**
 * How far what two people are looking for agrees, from 0 to 1; null when either has not said
 * or is still figuring it out, which is not counted against them.
 */
export function intentionScore(a: string, b: string): number | null {
  const left = intentions.get(a), right = intentions.get(b)
  if (!left || !right) return null
  const common = left.filter(value => right.includes(value)).length
  return Math.sqrt((common / left.length) * (common / right.length))
}

/** The candidates with their scores, best first; equal scores are ordered by id. */
export function rankDatingPool(viewer: DatingSignals, candidates: readonly DatingCandidate[]) {
  return candidates.map(candidate => {
    const interests = interestSimilarity(viewer.interests, candidate.interests)
    const availability = continuousAvailabilityScore(viewer.intervals, candidate.intervals, datingConfig.usableOverlapMinutes, datingConfig.overlapCapMinutes)
    const components = {
      intention: intentionScore(viewer.intention, candidate.intention) ?? datingConfig.neutral,
      interests: interests.score ?? datingConfig.neutral,
      availability: availability.score ?? datingConfig.neutral,
      distance: reciprocalDistanceScore(candidate.distanceMiles, candidate.viewerRadiusMiles, candidate.candidateRadiusMiles),
    }
    const score = (Object.keys(components) as (keyof typeof components)[])
      .reduce((total, component) => total + components[component] * datingConfig.weights[component], 0)
    return { id: candidate.id, score, components }
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, 'en'))
}
