import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { take, type Limit } from '../http/rate-limit.js'
import { eventPhotoLookups, events } from './schema.js'
import { coolDown, coolingDown, SBENGAGED } from './sbengaged-cooldown.js'
import { fetchPhoto, type Network, type PhotoAnswer } from './sbengaged-source.js'
import { takingPlace } from './service.js'

// SB Engaged's calendar carries no pictures. An event's poster is asked for separately, one
// event per request and a few events per round, so that SB Engaged is never asked much at once.
// `events.image_url` holds the poster's address at SB Engaged; the picture itself is not copied.

const HOUR = 60 * 60 * 1000
const ROUND_SECONDS = 5 * 60
/** One round per five-minute slot of the clock, whatever starts it and however often. */
const rounds: Limit = { name: 'events.photo-lookups', max: 1, windowSeconds: ROUND_SECONDS }
const LOOKUPS_PER_ROUND = 10
const FAILURES_PER_ROUND = 3
const ROUND_MILLISECONDS = 50_000
const PAUSE_MILLISECONDS = 1000
/** How long a lookup taken by a round is kept from other rounds: longer than a round lasts. */
const HOLD_MILLISECONDS = 2 * 60 * 1000

const instant = (date: Date) => sql`${date.toISOString()}::timestamptz`

/** Whether an event starts within two days of `now`: the poster of such an event is checked more often. */
const startsSoon = (startsAt: Date | null, now: Date) => startsAt !== null && startsAt.getTime() <= now.getTime() + 48 * HOUR

/**
 * When to look for an event's poster again after a lookup at `checkedAt` that got an answer: six
 * hours later for an event that has a poster and starts soon, a day later for any other.
 */
export function nextLookupAt(checkedAt: Date, event: { hasPhoto: boolean, startsAt: Date | null }, now: Date) {
  return new Date(checkedAt.getTime() + (event.hasPhoto && startsSoon(event.startsAt, now) ? 6 : 24) * HOUR)
}

interface Lookup {
  eventId: string
  externalId: string
  startsAt: Date | null
  failures: number
}

/**
 * Takes the lookups a round does: up to ten that are due, for events still to come or under way.
 * Events about to start come first, then events never looked up. Each is held back for a while,
 * so that no other round takes it and one this round does not reach comes due again by itself.
 */
function claim(db: Db, now: Date): Promise<Lookup[]> {
  return db.transaction(async tx => {
    const due = await tx
      .select({ eventId: events.id, externalId: events.externalId, startsAt: events.startsAt, failures: eventPhotoLookups.failures })
      .from(eventPhotoLookups)
      .innerJoin(events, eq(events.id, eventPhotoLookups.eventId))
      .where(and(
        lte(eventPhotoLookups.nextAttemptAt, now),
        eq(events.source, SBENGAGED),
        takingPlace,
        sql`coalesce(${events.endsAt}, ${events.startsAt}) >= ${instant(now)}`,
      ))
      .orderBy(
        sql`${events.startsAt} > ${instant(new Date(now.getTime() + 48 * HOUR))}`,
        sql`${eventPhotoLookups.checkedAt} is not null`,
        asc(eventPhotoLookups.nextAttemptAt),
        asc(events.startsAt),
        asc(events.id),
      )
      .limit(LOOKUPS_PER_ROUND)
      .for('update', { of: eventPhotoLookups, skipLocked: true })
    if (due.length) {
      await tx.update(eventPhotoLookups)
        .set({ nextAttemptAt: new Date(now.getTime() + HOLD_MILLISECONDS) })
        .where(inArray(eventPhotoLookups.eventId, due.map(lookup => lookup.eventId)))
    }
    return due
  })
}

/** When to ask again after `answer`. A lookup that keeps failing waits longer each time, up to six hours. */
function retryAt(lookup: Lookup, answer: PhotoAnswer, now: Date, random: () => number) {
  switch (answer.outcome) {
    case 'photo': return nextLookupAt(now, { hasPhoto: true, startsAt: lookup.startsAt }, now)
    case 'no_photo':
    case 'unavailable': return new Date(now.getTime() + 24 * HOUR)
    case 'rate_limited': return new Date(now.getTime() + answer.cooldownSeconds * 1000)
    case 'failed': {
      const seconds = Math.min(6 * 3600, 60 * 2 ** Math.min(lookup.failures, 8)) + Math.floor(random() * 30)
      return new Date(now.getTime() + seconds * 1000)
    }
  }
}

/** Stores what a lookup found. An event keeps the poster it has when SB Engaged names none. */
async function complete(db: Db, lookup: Lookup, answer: PhotoAnswer, now: Date, random: () => number) {
  const answered = answer.outcome === 'photo' || answer.outcome === 'no_photo'
  await db.transaction(async tx => {
    if (answered) {
      await tx.update(events)
        .set({ ...(answer.outcome === 'photo' ? { imageUrl: answer.imageUrl } : {}), detailsSyncedAt: now, updatedAt: sql`now()` })
        .where(eq(events.id, lookup.eventId))
    }
    await tx.update(eventPhotoLookups)
      .set({
        outcome: answer.outcome,
        nextAttemptAt: retryAt(lookup, answer, now, random),
        attempts: sql`${eventPhotoLookups.attempts} + 1`,
        ...(answered ? { checkedAt: now, failures: 0 } : { failures: sql`${eventPhotoLookups.failures} + 1` }),
        lastHttpStatus: answer.httpStatus,
      })
      .where(eq(eventPhotoLookups.eventId, lookup.eventId))
  })
}

export interface PhotoRound {
  /**
   * `idle`: every lookup taken got an answer. `partial`: some failed. `cooldown`: SB Engaged
   * asked to be left alone, before or during the round. `busy`: this slot's round has run.
   */
  state: 'idle' | 'partial' | 'cooldown' | 'busy'
  /** Lookups that asked SB Engaged. */
  processed: number
}

export interface PhotoRoundOptions {
  network?: Network
  now?: () => Date
  /** Waits between two lookups. */
  pause?: (milliseconds: number) => Promise<void>
  random?: () => number
}

/**
 * One round of poster lookups: at most ten, a second apart, for at most fifty seconds. It ends
 * early after three failures and at once when SB Engaged asks to be left alone, which is stored
 * before anything else. Only one round runs per five-minute slot. A round cut short leaves
 * nothing to repair: what it did not finish comes due again.
 */
export async function lookUpPhotos(db: Db, options: PhotoRoundOptions = {}): Promise<PhotoRound> {
  const { network = fetch, now = () => new Date(), random = Math.random } = options
  const pause = options.pause ?? (milliseconds => new Promise<void>(resolve => setTimeout(resolve, milliseconds)))
  const started = now()
  if (await coolingDown(db, started)) return { state: 'cooldown', processed: 0 }
  const slot = Math.floor(started.getTime() / (ROUND_SECONDS * 1000))
  if (await take(db, rounds, String(slot)) !== null) return { state: 'busy', processed: 0 }
  let processed = 0
  let failed = 0
  for (const lookup of await claim(db, started)) {
    if (now().getTime() - started.getTime() >= ROUND_MILLISECONDS) break
    if (processed) await pause(PAUSE_MILLISECONDS)
    const answer = await fetchPhoto(lookup.externalId, network, now())
    if (answer.outcome === 'rate_limited') await coolDown(db, now(), answer.cooldownSeconds)
    await complete(db, lookup, answer, now(), random)
    processed += 1
    if (answer.outcome === 'rate_limited') return { state: 'cooldown', processed }
    if (answer.outcome === 'failed') failed += 1
    if (failed >= FAILURES_PER_ROUND) break
  }
  return { state: failed ? 'partial' : 'idle', processed }
}
