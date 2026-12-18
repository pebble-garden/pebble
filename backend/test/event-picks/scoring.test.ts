import { describe, expect, it } from 'vitest'
import {
  interestMatches, interestTerms, proximityScore, rankEventPicks, soonnessScore, type Candidate, type EventPool, type RankedEvent,
} from '../../src/event-picks/scoring.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const now = new Date('2026-11-16T12:00:00.000Z')
const inHours = (hours: number) => new Date(now.getTime() + hours * HOUR)
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let nextId = 0
/** An event with no category or description, three days ahead and at no known distance, unless told otherwise. */
function event(title: string, values: Partial<RankedEvent> & Partial<Omit<Candidate, 'event'>> = {}): Candidate {
  const { viewerDistanceMiles = null, peerDistanceMiles = null, ...rest } = values
  return { event: { id: uuid(++nextId), title, description: null, category: null, startsAt: inHours(72), ...rest }, viewerDistanceMiles, peerDistanceMiles }
}

const pool = (candidates: Candidate[], values: Partial<EventPool> = {}): EventPool =>
  ({ viewerInterests: ['Music'], peerInterests: ['Music'], viewerRadiusMiles: null, peerRadiusMiles: null, candidates, ...values })

const titles = (picks: { event: RankedEvent }[]) => picks.map(pick => pick.event.title)

describe('interestMatches', () => {
  it('finds an offered interest by its own name and by the words that go with it', () => {
    expect(interestMatches('Music', 'Jazz on the lawn')).toBe(true)
    expect(interestMatches('Music', 'Open mic night')).toBe(true)
    expect(interestMatches('Music', 'Music trivia')).toBe(true)
    expect(interestMatches('Coffee', 'Meet at the café')).toBe(true)
    expect(interestMatches('Sports', 'Volleyball club practice')).toBe(true)
    expect(interestMatches('Music', 'Pottery for beginners')).toBe(false)
  })

  it('matches whole words only', () => {
    expect(interestMatches('Art', 'Start of term party')).toBe(false)
    expect(interestMatches('Art', 'Art, crafts and cocoa')).toBe(true)
    expect(interestMatches('Movies', 'Filming permit office hours')).toBe(false)
    expect(interestMatches('Gaming', 'Board game night')).toBe(true)
    expect(interestMatches('Gaming', 'Games of chance')).toBe(false)
  })

  it('compares without regard to case, accents written two ways, dashes or spacing', () => {
    expect(interestMatches('music', 'LIVE MUSIC')).toBe(true)
    expect(interestMatches('Coffee', 'Café crawl')).toBe(true)
    expect(interestMatches('Music', 'Open-mic   night')).toBe(true)
    expect(interestMatches('Rock climbing', 'Intro to rock–climbing')).toBe(true)
  })

  it('matches an interest someone wrote themselves by its own words', () => {
    expect(interestMatches('Rock climbing', 'Intro to rock climbing')).toBe(true)
    expect(interestMatches('Rock climbing', 'Rock concert')).toBe(false)
    expect(interestMatches('Chess', 'Chess club')).toBe(true)
    expect(interestMatches('  ', 'Anything at all')).toBe(false)
  })

  it('matches the singular of a plural interest, for words longer than three letters', () => {
    expect(interestMatches('Picnics', 'Picnic on the lawn')).toBe(true)
    expect(interestMatches('Picnics', 'Picnics on the lawn')).toBe(true)
    expect(interestTerms('Bus')).toEqual(['bus'])
    expect(interestTerms('Picnics')).toEqual(['picnics', 'picnic'])
  })

  it('treats the spellings of one interest as that interest, either way round', () => {
    expect(interestMatches('sci-fi', 'Science fiction book club')).toBe(true)
    expect(interestMatches('Science fiction', 'Sci-fi movie night')).toBe(true)
    expect(interestMatches('boardgames', 'Board games evening')).toBe(true)
    expect(interestMatches('Board games', 'Boardgames evening')).toBe(true)
  })

  it('ignores phrases in which a word of the topic means something else', () => {
    expect(interestMatches('Art', 'Latte art throwdown')).toBe(false)
    expect(interestMatches('Art', 'Tour of the state of the art lab')).toBe(false)
    expect(interestMatches('Art', 'Martial arts club')).toBe(false)
    expect(interestMatches('Art', 'Martial art basics')).toBe(false)
    expect(interestMatches('Music', 'Resistance band workout')).toBe(false)
    expect(interestMatches('Music', 'Exercise bands 101')).toBe(false)
    expect(interestMatches('Movies', 'Film photography walk')).toBe(false)
  })

  it('still matches what else the text says of the topic', () => {
    expect(interestMatches('Art', 'Martial arts demo at the Arts center')).toBe(true)
    expect(interestMatches('Music', 'Resistance band workout with a live band')).toBe(true)
    expect(interestMatches('Photography', 'Film photography walk')).toBe(true)
    expect(interestMatches('Coffee', 'Latte art throwdown')).toBe(true)
  })
})

describe('proximityScore', () => {
  const radii = { viewerRadiusMiles: 10, peerRadiusMiles: 20 }

  it('is 1 at the middle of both areas and 0 at the edge of either', () => {
    expect(proximityScore({ viewerDistanceMiles: 0, peerDistanceMiles: 0 }, radii)).toBe(1)
    expect(proximityScore({ viewerDistanceMiles: 10, peerDistanceMiles: 0 }, radii)).toBe(0)
    expect(proximityScore({ viewerDistanceMiles: 0, peerDistanceMiles: 20 }, radii)).toBe(0)
    expect(proximityScore({ viewerDistanceMiles: 12, peerDistanceMiles: 0 }, radii)).toBe(0)
  })

  it('is the geometric mean of the two sides', () => {
    expect(proximityScore({ viewerDistanceMiles: 5, peerDistanceMiles: 0 }, radii)).toBeCloseTo(Math.sqrt(0.5), 10)
    expect(proximityScore({ viewerDistanceMiles: 5, peerDistanceMiles: 15 }, radii)).toBeCloseTo(Math.sqrt(0.5 * 0.25), 10)
  })

  it('counts only a side whose distance and radius are both known, and is 0.5 with neither', () => {
    expect(proximityScore({ viewerDistanceMiles: 2.5, peerDistanceMiles: null }, radii)).toBe(0.75)
    expect(proximityScore({ viewerDistanceMiles: null, peerDistanceMiles: 5 }, radii)).toBe(0.75)
    expect(proximityScore({ viewerDistanceMiles: 2, peerDistanceMiles: 5 }, { viewerRadiusMiles: null, peerRadiusMiles: 20 })).toBe(0.75)
    expect(proximityScore({ viewerDistanceMiles: null, peerDistanceMiles: null }, radii)).toBe(0.5)
    expect(proximityScore({ viewerDistanceMiles: 2, peerDistanceMiles: 5 }, { viewerRadiusMiles: null, peerRadiusMiles: null })).toBe(0.5)
  })
})

describe('soonnessScore', () => {
  it('falls from 1 for an event starting now to 0 for one two weeks away', () => {
    expect(soonnessScore(now, now)).toBe(1)
    expect(soonnessScore(inHours(7 * 24), now)).toBe(0.5)
    expect(soonnessScore(inHours(14 * 24), now)).toBe(0)
  })

  it('is nothing for an event that has started, is further away or has no start', () => {
    expect(soonnessScore(new Date(now.getTime() - 1), now)).toBeNull()
    expect(soonnessScore(new Date(now.getTime() + 14 * DAY + 1), now)).toBeNull()
    expect(soonnessScore(null, now)).toBeNull()
  })
})

describe('rankEventPicks', () => {
  it('reads an event\'s category, title and description', () => {
    const picks = rankEventPicks(pool([
      event('Friday social', { category: 'Music' }),
      event('Jazz night'),
      event('Evening on the lawn', { description: 'With a student choir.' }),
      event('Pottery for beginners', { category: 'Workshop', description: 'Clay provided.' }),
    ]), now)

    expect(titles(picks).sort()).toEqual(['Evening on the lawn', 'Friday social', 'Jazz night'])
  })

  it('names the interest the two share, each in their own words', () => {
    const [pick] = rankEventPicks(pool([event('Sci-fi film night')], { viewerInterests: ['Hiking', 'sci-fi'], peerInterests: ['Science fiction'] }), now)
    expect(pick!.reason).toEqual({ kind: 'shared', viewerInterest: 'sci-fi', peerInterest: 'Science fiction' })
  })

  it('names one interest of each when the event suits a different interest of each', () => {
    const [pick] = rankEventPicks(pool([event('Jazz brunch')], { viewerInterests: ['Chess', 'Music'], peerInterests: ['Food', 'Music videos'] }), now)
    expect(pick!.reason).toEqual({ kind: 'both', viewerInterest: 'Music', peerInterest: 'Food' })
  })

  it('names the one interest when the event suits only one of the two', () => {
    const jazz = [event('Jazz night')]
    expect(rankEventPicks(pool(jazz, { viewerInterests: ['Music'], peerInterests: ['Chess'] }), now)[0]!.reason).toEqual({ kind: 'viewer', viewerInterest: 'Music', peerInterest: null })
    expect(rankEventPicks(pool(jazz, { viewerInterests: ['Chess'], peerInterests: ['Music'] }), now)[0]!.reason).toEqual({ kind: 'peer', viewerInterest: null, peerInterest: 'Music' })
  })

  it('picks nothing that suits neither, has started, is more than two weeks away or has no start', () => {
    const picks = rankEventPicks(pool([
      event('Pottery for beginners'),
      event('Jazz, already on', { startsAt: inHours(-1) }),
      event('Jazz, next month', { startsAt: inHours(15 * 24) }),
      event('Jazz, some day', { startsAt: null }),
    ]), now)
    expect(picks).toEqual([])
    expect(rankEventPicks(pool([event('Jazz night')], { viewerInterests: [], peerInterests: [] }), now)).toEqual([])
  })

  it('puts a shared interest before one of each, and that before one person\'s', () => {
    const interests = { viewerInterests: ['Music', 'Chess'], peerInterests: ['Music', 'Food'] }
    const picks = rankEventPicks(pool([event('Chess club'), event('Chess and pizza'), event('Jazz night')], interests), now)

    expect(picks.map(pick => [pick.event.title, pick.reason.kind])).toEqual([['Jazz night', 'shared'], ['Chess and pizza', 'both'], ['Chess club', 'viewer']])
  })

  it('weighs fit at 0.6, closeness at 0.25 and soonness at 0.15', () => {
    // A shared interest two weeks away at the edge of an area scores 0.6; one person's interest
    // starting now in the middle of both scores 0.35 × 0.6 + 0.25 + 0.15 = 0.61.
    const far = event('Jazz night', { startsAt: inHours(14 * 24), viewerDistanceMiles: 10, peerDistanceMiles: 0 })
    const near = event('Chess club', { startsAt: now, viewerDistanceMiles: 0, peerDistanceMiles: 0 })
    const interests = { viewerInterests: ['Music', 'Chess'], peerInterests: ['Music'], viewerRadiusMiles: 10, peerRadiusMiles: 10 }

    expect(titles(rankEventPicks(pool([far, near], interests), now))).toEqual(['Chess club', 'Jazz night'])
    // With the chess event a tenth of the way out on both sides it scores 0.21 + 0.225 + 0.15 = 0.585.
    const lessNear = { ...near, viewerDistanceMiles: 1, peerDistanceMiles: 1 }
    expect(titles(rankEventPicks(pool([far, lessNear], interests), now))).toEqual(['Jazz night', 'Chess club'])
  })

  it('prefers the nearer of two events that are otherwise alike, and the sooner', () => {
    const radii = { viewerRadiusMiles: 10, peerRadiusMiles: 10 }
    const nearer = rankEventPicks(pool([
      event('Jazz far', { viewerDistanceMiles: 8, peerDistanceMiles: 8 }),
      event('Jazz near', { viewerDistanceMiles: 1, peerDistanceMiles: 1 }),
    ], radii), now)
    expect(titles(nearer)).toEqual(['Jazz near', 'Jazz far'])

    const sooner = rankEventPicks(pool([event('Jazz later', { startsAt: inHours(100) }), event('Jazz sooner', { startsAt: inHours(10) })]), now)
    expect(titles(sooner)).toEqual(['Jazz sooner', 'Jazz later'])
  })

  it('orders events of one score and one start by id', () => {
    const picks = rankEventPicks(pool([
      event('Jazz c', { id: uuid(903) }), event('Jazz a', { id: uuid(901) }), event('Jazz b', { id: uuid(902) }),
    ]), now)
    expect(titles(picks)).toEqual(['Jazz a', 'Jazz b', 'Jazz c'])
  })

  it('picks at most three', () => {
    const picks = rankEventPicks(pool([1, 2, 3, 4, 5].map(n => event(`Jazz night ${n}`, { startsAt: inHours(n) }))), now)
    expect(titles(picks)).toEqual(['Jazz night 1', 'Jazz night 2', 'Jazz night 3'])
  })

  it('picks one event of a category, compared without regard to case or dashes', () => {
    const picks = rankEventPicks(pool([
      event('Jazz night', { category: 'Live Music', startsAt: inHours(1) }),
      event('Choir evening', { category: 'live-music', startsAt: inHours(2) }),
      event('Concert in the park', { category: 'Outdoors', startsAt: inHours(3) }),
      event('Karaoke', { startsAt: inHours(4) }),
      event('Open mic', { startsAt: inHours(5) }),
    ]), now)

    expect(titles(picks)).toEqual(['Jazz night', 'Concert in the park', 'Karaoke'])
  })

  it('picks one event of a title, and goes on to the next best', () => {
    const picks = rankEventPicks(pool([
      event('Jazz Night', { startsAt: inHours(1) }),
      event('jazz  night', { startsAt: inHours(2) }),
      event('Jazz-night', { startsAt: inHours(3) }),
      event('Karaoke', { startsAt: inHours(4) }),
      event('Open mic', { startsAt: inHours(5) }),
      event('Recital', { startsAt: inHours(6) }),
    ]), now)

    expect(titles(picks)).toEqual(['Jazz Night', 'Karaoke', 'Open mic'])
  })

  it('hands back each picked event as it was given, without its distances', () => {
    const jazz = event('Jazz night', { viewerDistanceMiles: 1, peerDistanceMiles: 2 })
    const picks = rankEventPicks(pool([jazz], { viewerRadiusMiles: 10, peerRadiusMiles: 10 }), now)

    expect(picks).toEqual([{ event: jazz.event, reason: { kind: 'shared', viewerInterest: 'Music', peerInterest: 'Music' } }])
    expect(picks[0]!.event).toBe(jazz.event)
  })
})
