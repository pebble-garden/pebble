import { EVENT_PICKS_LIMIT, type EventPickReason } from '../../../shared/event-picks.js'
import { canonicalInterest, interestAliases } from '../../../shared/interests.js'

// Picks events for two people by what the events are about: how well an event fits the two
// people's interests, how close it is to where each of them looks for others, and how soon it
// starts. Nothing here reads the database.

export const EVENT_PICKS_VERSION = 'event-picks-v1'
const WEIGHTS = { relevance: 0.6, proximity: 0.25, soonness: 0.15 }
/** Only events that start within two weeks are picked. */
const HORIZON_HOURS = 14 * 24

/** What a ranking reads of an event. */
export interface RankedEvent {
  id: string
  title: string
  description: string | null
  category: string | null
  startsAt: Date | null
}

/** An event that may be picked, with its distance from the middle of each person's search area where that is known. */
export interface Candidate<E extends RankedEvent = RankedEvent> {
  event: E
  viewerDistanceMiles: number | null
  peerDistanceMiles: number | null
}

/** Everything a ranking reads: the two people's interests, the radius of each one's search area and the events. */
export interface EventPool<E extends RankedEvent = RankedEvent> {
  viewerInterests: readonly string[]
  peerInterests: readonly string[]
  viewerRadiusMiles: number | null
  peerRadiusMiles: number | null
  candidates: readonly Candidate<E>[]
}

// Words that say an event suits one of the interests the app offers. An interest someone wrote
// themselves matches its own words.
const interestKeywords: Readonly<Record<string, readonly string[]>> = {
  coffee: ['coffee', 'cafe', 'café', 'espresso', 'latte'],
  art: ['art', 'arts', 'gallery', 'exhibit', 'exhibition', 'museum', 'painting', 'drawing', 'craft', 'crafts', 'ceramics', 'pottery', 'sculpture', 'theatre', 'theater'],
  music: ['music', 'musical', 'musician', 'musicians', 'concert', 'band', 'bands', 'jazz', 'choir', 'orchestra', 'open mic', 'a cappella', 'dj', 'symphony', 'recital', 'karaoke'],
  outdoors: ['outdoor', 'outdoors', 'hike', 'hiking', 'trail', 'park', 'beach', 'nature', 'garden', 'kayak', 'kayaking', 'camping', 'picnic'],
  food: ['food', 'dinner', 'lunch', 'brunch', 'breakfast', 'tasting', 'cooking', 'baking', 'pizza', 'snacks', 'potluck', 'picnic', 'dining'],
  gaming: ['gaming', 'esports', 'board game', 'board games', 'trivia', 'video game', 'video games'],
  photography: ['photo', 'photos', 'photography', 'photographer', 'photographers', 'camera'],
  movies: ['movie', 'movies', 'film', 'films', 'screening', 'cinema'],
  fitness: ['fitness', 'yoga', 'running', 'workout', 'gym', 'dance', 'zumba', 'pilates', 'cycling'],
  study: ['study', 'workshop', 'workshops', 'lecture', 'seminar', 'tutoring', 'library'],
  sports: ['sports', 'sport', 'basketball', 'soccer', 'football', 'baseball', 'volleyball', 'tennis', 'hockey', 'lacrosse', 'athletics'],
}

// Phrases in which a word of a topic means something else. What else the text says of the topic
// still counts.
const exclusions: Readonly<Record<string, RegExp>> = {
  art: /\b(?:latte art|state of the art|martial arts?)\b/gu,
  music: /\b(?:resistance|exercise) bands?\b/gu,
  movies: /\bfilm photography\b/gu,
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Text as it is compared: one case, one form of each letter, dashes and runs of space as one space. */
const searchable = (value: string) => value.normalize('NFC').toLowerCase().replace(/[-‐‑–—]/gu, ' ').replace(/\s+/gu, ' ').trim()

/** The words and phrases that show an event suits an interest. */
export function interestTerms(label: string): string[] {
  const canonical = canonicalInterest(label)
  if (!canonical) return []
  const aliases = Object.keys(interestAliases).filter(alias => interestAliases[alias] === canonical)
  const terms = [label, canonical, ...aliases, ...(interestKeywords[canonical] ?? [])].map(searchable)
  // A plural interest ("Picnics") also matches its singular.
  return [...new Set(terms.flatMap(term => (term.length > 3 && term.endsWith('s') ? [term, term.slice(0, -1)] : [term])))]
}

/** Whether a text speaks of an interest: one of its terms stands in it as whole words. */
export function interestMatches(label: string, text: string) {
  const exclusion = exclusions[canonicalInterest(label)]
  const haystack = exclusion ? searchable(text).replace(exclusion, ' ') : searchable(text)
  return interestTerms(label).some(term => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(term)}($|[^\\p{L}\\p{N}])`, 'u').test(haystack))
}

/**
 * How well an event fits the two: 1 when it suits an interest they share, 0.6 when it suits a
 * different interest of each, 0.35 when it suits one of them. Null when it suits neither.
 */
function relevance(event: RankedEvent, viewer: readonly string[], peer: readonly string[]): { score: number, reason: EventPickReason } | null {
  const text = [event.category, event.title, event.description].filter(Boolean).join(' \n ')
  const viewerHits = viewer.filter(label => interestMatches(label, text))
  const peerHits = peer.filter(label => interestMatches(label, text))
  const peerByTopic = new Map(peer.map(label => [canonicalInterest(label), label]))
  const shared = viewerHits.find(label => peerByTopic.has(canonicalInterest(label)))
  if (shared) return { score: 1, reason: { kind: 'shared', viewerInterest: shared, peerInterest: peerByTopic.get(canonicalInterest(shared)) ?? shared } }
  if (viewerHits.length && peerHits.length) return { score: 0.6, reason: { kind: 'both', viewerInterest: viewerHits[0]!, peerInterest: peerHits[0]! } }
  if (viewerHits.length) return { score: 0.35, reason: { kind: 'viewer', viewerInterest: viewerHits[0]!, peerInterest: null } }
  if (peerHits.length) return { score: 0.35, reason: { kind: 'peer', viewerInterest: null, peerInterest: peerHits[0]! } }
  return null
}

/**
 * How close an event is to the two search areas: 1 at the middle of an area, 0 at its edge, and
 * the geometric mean of the two sides, so that an event at the edge of either area scores 0.
 * 0.5 when the distance is known on neither side.
 */
export function proximityScore(candidate: Pick<Candidate, 'viewerDistanceMiles' | 'peerDistanceMiles'>, pool: Pick<EventPool, 'viewerRadiusMiles' | 'peerRadiusMiles'>) {
  const sides: [number | null, number | null][] = [[candidate.viewerDistanceMiles, pool.viewerRadiusMiles], [candidate.peerDistanceMiles, pool.peerRadiusMiles]]
  const closeness = sides.flatMap(([distance, radius]) => (distance === null || !radius ? [] : [Math.max(0, 1 - distance / radius)]))
  if (!closeness.length) return 0.5
  return closeness.reduce((product, value) => product * value, 1) ** (1 / closeness.length)
}

/** How soon an event starts: 1 for one starting now, 0 for one two weeks away. Null when it has started or is further away. */
export function soonnessScore(startsAt: Date | null, now: Date) {
  if (!startsAt) return null
  const hours = (startsAt.getTime() - now.getTime()) / 3_600_000
  if (hours < 0 || hours > HORIZON_HOURS) return null
  return 1 - hours / HORIZON_HOURS
}

/**
 * The best events of the pool for the two people, best first, each with why it was picked: at
 * most three, no two of one category and no two with one title.
 */
export function rankEventPicks<E extends RankedEvent>(pool: EventPool<E>, now: Date): { event: E, reason: EventPickReason }[] {
  const scored = pool.candidates.flatMap(candidate => {
    const { event } = candidate
    const fit = relevance(event, pool.viewerInterests, pool.peerInterests)
    const soon = soonnessScore(event.startsAt, now)
    if (!fit || soon === null) return []
    const score = WEIGHTS.relevance * fit.score + WEIGHTS.proximity * proximityScore(candidate, pool) + WEIGHTS.soonness * soon
    return [{ event, reason: fit.reason, score, startsAt: event.startsAt!.getTime() }]
  }).sort((a, b) => b.score - a.score || a.startsAt - b.startsAt || (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0))

  const categories = new Set<string>()
  const titles = new Set<string>()
  const picks: { event: E, reason: EventPickReason }[] = []
  for (const { event, reason } of scored) {
    if (picks.length === EVENT_PICKS_LIMIT) break
    const category = event.category ? searchable(event.category) : null
    const title = searchable(event.title)
    if ((category && categories.has(category)) || titles.has(title)) continue
    if (category) categories.add(category)
    titles.add(title)
    picks.push({ event, reason })
  }
  return picks
}
