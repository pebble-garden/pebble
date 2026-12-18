import { users } from '../../src/auth/schema.js'
import { datingProfiles } from '../../src/dating/schema.js'
import type { Point } from '../../src/db/columns.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { photoBytes, photos } from '../../src/photos/schema.js'
import { profileInterests, profiles } from '../../src/profile/schema.js'
import { datingTargetColumns } from '../../src/rules/dating.js'
import type { DiscoveryMode } from '../../src/rules/location.js'
import { CAMPUS, turns } from '../fixtures.js'
import type { createHarness } from '../harness.js'

type Harness = ReturnType<typeof createHarness>

const CHUNK = 1000

/**
 * Many people who take part in a mode, written in a few statements: each has a profile, one
 * or more interests, a primary photo and a usable search area, like `friend()` and `dater()`
 * in the fixtures. They cannot sign in. Returns their ids in the order of `index`.
 */
export async function crowd(h: Harness, mode: DiscoveryMode, count: number, each: { at?: (index: number) => Point, interests?: (index: number) => string[] } = {}) {
  const { db } = h
  const nonce = crypto.randomUUID().slice(0, 8)
  const ids: string[] = []
  for (let start = 0; start < count; start += CHUNK) {
    const indexes = Array.from({ length: Math.min(CHUNK, count - start) }, (_, offset) => start + offset)
    const created = await db.insert(users).values(indexes.map(index => ({ email: `crowd-${nonce}-${index}@example.edu`, emailVerified: true }))).returning({ id: users.id })
    const chunk = created.map(row => row.id)
    await db.insert(profiles).values(chunk.map((userId, at) => ({
      userId, username: `crowd.${nonce}.${indexes[at]}`, displayName: `Crowd ${indexes[at]}`, bio: 'One of many.', birthdate: turns(21, -100), city: 'Stony Brook',
    })))
    await db.insert(profileInterests).values(chunk.flatMap((userId, at) => (each.interests?.(indexes[at]!) ?? ['Coffee']).map(label => ({ userId, label }))))
    const stored = await db.insert(photoBytes).values(chunk.map(userId => ({ userId, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) })))
      .returning({ id: photoBytes.photoId, userId: photoBytes.userId })
    await db.insert(photos).values(stored.map(({ id, userId }) => ({
      id, userId, position: 1, contentType: 'image/jpeg', byteSize: 4, width: 1080, height: 1350,
    })))
    const areas = await db.insert(searchLocations).values(chunk.map((userId, at) => ({
      userId, mode, origin: 'map-pin', areaLabel: 'Stony Brook', location: each.at?.(indexes[at]!) ?? CAMPUS, requestId: crypto.randomUUID(),
    }))).returning({ id: searchLocations.id })
    if (mode === 'friends') {
      await db.insert(friendsPreferences).values(chunk.map((userId, at) => ({
        userId, revision: 1, ageMin: 18, ageMax: 99, radiusMiles: 25, searchLocationId: areas[at]!.id, setupStarted: true,
      })))
    } else {
      const identity = { gender: 'Woman', sexuality: 'Bisexual', clarifiedTargets: [] }
      await db.insert(datingProfiles).values(chunk.map((userId, at) => ({
        userId, revision: 1, ...identity, ...datingTargetColumns(identity), intent: 'Long-term relationship', style: 'Monogamy',
        enabled: true, ageMin: 18, ageMax: 99, radiusMiles: 25, searchLocationId: areas[at]!.id,
      })))
    }
    ids.push(...chunk)
  }
  return ids
}
