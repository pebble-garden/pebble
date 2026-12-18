import { eq, sql } from 'drizzle-orm'
import { datingCampusDate } from '../../shared/dating.js'
import { users } from '../src/auth/schema.js'
import { blocks } from '../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../src/conversations/schema.js'
import { datingProfiles } from '../src/dating/schema.js'
import type { Point } from '../src/db/columns.js'
import { friendsPreferences } from '../src/friends/schema.js'
import { searchLocations } from '../src/locations/schema.js'
import { photoBytes, photoGalleries, photos } from '../src/photos/schema.js'
import { profileInterests, profiles } from '../src/profile/schema.js'
import { pushDevices } from '../src/push/schema.js'
import { revokeContact } from '../src/rules/connections.js'
import { datingTargetColumns } from '../src/rules/dating.js'
import type { DiscoveryMode } from '../src/rules/location.js'
import { settings } from '../src/settings/schema.js'
import type { createHarness } from './harness.js'

type Harness = ReturnType<typeof createHarness>
export type TestUser = Awaited<ReturnType<Harness['user']>>

/** The middle of campus, where fixtures put a search area unless told otherwise. */
export const CAMPUS: Point = { latitude: 40.9126, longitude: -73.1234 }

/** A point `miles` due north of another, to within a few hundredths of a mile. */
export function milesNorth(point: Point, miles: number): Point {
  return { latitude: point.latitude + miles / 69.0, longitude: point.longitude }
}

/**
 * The birthdate of someone who turns `age` in `inDays` days on the campus calendar: 0 for
 * today, 1 for tomorrow (so they are still a year younger), negative for a birthday already past.
 */
export function turns(age: number, inDays = 0) {
  const [year, month, day] = datingCampusDate(new Date())!.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year - age, month - 1, day))
  // 29 February in a year that has none: the day before, as Postgres does.
  if (date.getUTCMonth() !== month - 1) date.setUTCDate(0)
  date.setUTCDate(date.getUTCDate() + inDays)
  return date.toISOString().slice(0, 10)
}

/** State builders for tests. Each writes rows directly, the way the owning module leaves them. */
export function createFixtures(h: Harness) {
  const { db } = h
  const pair = (a: TestUser, b: TestUser) => (a.id < b.id ? { userA: a.id, userB: b.id } : { userA: b.id, userB: a.id })

  /** A photo row with its bytes. Position 1 is the primary photo. */
  async function photo(user: TestUser, position = 1) {
    await db.insert(photoGalleries).values({ userId: user.id, revision: 1 })
      .onConflictDoUpdate({ target: photoGalleries.userId, set: { revision: sql`${photoGalleries.revision} + 1` } })
    const [stored] = await db.insert(photoBytes).values({ userId: user.id, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }).returning({ id: photoBytes.photoId })
    const [row] = await db.insert(photos).values({ id: stored!.id, userId: user.id, position, contentType: 'image/jpeg', byteSize: 4, width: 1080, height: 1350 }).returning()
    return row!
  }

  /**
   * A user who has finished onboarding and whose profile is complete: a name, an adult's
   * birthdate (21 unless given), one interest and a primary photo. They have saved no settings,
   * so the defaults apply. Pass `interests: []` or `photo: false` for an unfinished profile.
   */
  async function onboarded(options: { email?: string, birthdate?: string, interests?: string[], photo?: boolean } = {}): Promise<TestUser> {
    const user = await h.user({ email: options.email })
    const name = `user${user.id.slice(0, 8)}`
    await db.insert(profiles).values({ userId: user.id, username: name, displayName: `User ${name.slice(4)}`, bio: 'Here for coffee and long walks.', birthdate: options.birthdate ?? turns(21, -100), city: 'Stony Brook' })
    const interests = options.interests ?? ['Coffee']
    if (interests.length > 0) await db.insert(profileInterests).values(interests.map(label => ({ userId: user.id, label })))
    if (options.photo !== false) await photo(user)
    return user
  }

  /** Saves settings for a user; switches not named keep their defaults. */
  async function saveSettings(user: TestUser, values: Partial<Omit<typeof settings.$inferInsert, 'userId'>>) {
    await db.insert(settings).values({ userId: user.id, revision: 1, ...values })
      .onConflictDoUpdate({ target: settings.userId, set: { ...values, revision: sql`${settings.revision} + 1` } })
  }

  /** A search area the user chose for a mode. Not in use until their preferences point at it. */
  async function searchLocation(user: TestUser, mode: DiscoveryMode, options: { at?: Point, origin?: 'place-search' | 'map-pin' | 'device-assisted', expiresAt?: Date | null } = {}) {
    const [row] = await db.insert(searchLocations).values({
      userId: user.id, mode, origin: options.origin ?? 'map-pin', areaLabel: 'Stony Brook', location: options.at ?? CAMPUS,
      requestId: crypto.randomUUID(), expiresAt: options.expiresAt ?? null,
    }).returning()
    return row!
  }

  /** Puts a user in Friends: preferences saved, started, and a usable search area on campus. */
  async function inFriends(user: TestUser, options: { at?: Point, ageMin?: number, ageMax?: number, radiusMiles?: number, setupStarted?: boolean } = {}) {
    const location = await searchLocation(user, 'friends', { at: options.at })
    await db.insert(friendsPreferences).values({
      userId: user.id, revision: 1, ageMin: options.ageMin ?? 18, ageMax: options.ageMax ?? 99, radiusMiles: options.radiusMiles ?? 25,
      searchLocationId: location.id, setupStarted: options.setupStarted ?? true,
    })
    return location
  }

  /**
   * Puts a user in Dating: complete details, a saved search, a usable search area on campus,
   * and enabled. A bisexual woman unless told otherwise, so that any two fixture users match.
   */
  async function inDating(user: TestUser, options: { at?: Point, gender?: string, sexuality?: string, clarifiedTargets?: string[], ageMin?: number, ageMax?: number, radiusMiles?: number, enabled?: boolean } = {}) {
    const location = await searchLocation(user, 'dating', { at: options.at })
    const identity = { gender: options.gender ?? 'Woman', sexuality: options.sexuality ?? 'Bisexual', clarifiedTargets: options.clarifiedTargets ?? [] }
    await db.insert(datingProfiles).values({
      userId: user.id, revision: 1, ...identity, ...datingTargetColumns(identity), intent: 'Long-term relationship', style: 'Monogamy',
      enabled: options.enabled ?? true, ageMin: options.ageMin ?? 18, ageMax: options.ageMax ?? 99, radiusMiles: options.radiusMiles ?? 25,
      searchLocationId: location.id,
    })
    return location
  }

  /** An onboarded user who takes part in Friends. */
  async function friend(options: Parameters<typeof inFriends>[1] & Parameters<typeof onboarded>[0] = {}) {
    const user = await onboarded(options)
    await inFriends(user, options)
    return user
  }

  /** An onboarded user who takes part in Dating. */
  async function dater(options: Parameters<typeof inDating>[1] & Parameters<typeof onboarded>[0] = {}) {
    const user = await onboarded(options)
    await inDating(user, options)
    return user
  }

  /** A request from one user that the other has not answered. It counts against the sender's daily limit. */
  async function request(from: TestUser, to: TestUser, mode: DiscoveryMode | null = 'friends') {
    await db.insert(sentConnectionRequests).values({ userId: from.id })
    const [row] = await db.insert(connections).values({ ...pair(from, to), initiatedBy: from.id, mode }).returning()
    return row!
  }

  /** An accepted connection, requested by `a`, with the pair's chat open. Returns the conversation id. */
  async function connect(a: TestUser, b: TestUser, mode: DiscoveryMode | null = 'friends') {
    await db.insert(connections).values({ ...pair(a, b), initiatedBy: a.id, mode, status: 'accepted', respondedAt: sql`now()` })
    const [conversation] = await db.insert(conversations).values(pair(a, b)).returning({ id: conversations.id })
    await db.insert(conversationParticipants).values([{ conversationId: conversation!.id, userId: a.id }, { conversationId: conversation!.id, userId: b.id }])
    return conversation!.id
  }

  /** Two connected users with messages in their chat, oldest first. Nobody has read anything. */
  async function conversation(a: TestUser, b: TestUser, sent: { from: TestUser, body: string }[]) {
    const conversationId = await connect(a, b)
    if (sent.length > 0) {
      await db.insert(messages).values(sent.map((message, index) => ({
        conversationId, seq: index + 1, senderId: message.from.id, body: message.body, clientRequestId: crypto.randomUUID(),
      })))
      await db.update(conversations).set({ lastSeq: sent.length }).where(eq(conversations.id, conversationId))
    }
    return conversationId
  }

  /** A block, with what placing one does to the pair's connection. */
  async function block(blocker: TestUser, blocked: TestUser) {
    await db.transaction(async tx => {
      await tx.insert(blocks).values({ blockerId: blocker.id, blockedId: blocked.id })
      await revokeContact(tx, blocker.id, blocked.id)
    })
  }

  /** A device registered for push notifications. */
  async function device(user: TestUser) {
    const token = `device-token-${crypto.randomUUID()}`
    await db.insert(pushDevices).values({ token, userId: user.id })
    return token
  }

  /** Bans a user until a time, by default for the next day. */
  async function ban(user: TestUser, until = new Date(Date.now() + 24 * 60 * 60 * 1000)) {
    await db.update(users).set({ bannedUntil: until }).where(eq(users.id, user.id))
  }

  return { photo, onboarded, saveSettings, searchLocation, inFriends, inDating, friend, dater, request, connect, conversation, block, device, ban }
}
