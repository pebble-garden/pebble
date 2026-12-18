import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import type { DatingProfile } from '../../../shared/dating.js'
import { onboard, saveProfile } from '../../src/profile/service.js'
import { users } from '../../src/auth/schema.js'
import { blockUser } from '../../src/blocks/service.js'
import { acceptRequest } from '../../src/connections/service.js'
import type { Deps } from '../../src/context.js'
import { sendMessage } from '../../src/conversations/service.js'
import { saveDatingPreferences, setDatingEnabled } from '../../src/dating/service.js'
import { requestFriend, saveFriendsPreferences, startFriends } from '../../src/friends/service.js'
import { runGardenCommand } from '../../src/garden/service.js'
import { createLocation } from '../../src/locations/service.js'
import { addPhoto } from '../../src/photos/service.js'
import { saveAvailabilityWindows, saveSchedule } from '../../src/schedule/service.js'

// Made-up people for a development database, written through the services the API uses, so
// they are in the state the app would have left them in.

/** The password of every seeded user. Development only. */
export const DEV_PASSWORD = 'pebble-dev-password'

/** The middle of campus; every seeded search area is within a mile of it. */
const CAMPUS = { latitude: 40.9126, longitude: -73.1234 }

type SeedDeps = Pick<Deps, 'db' | 'realtime' | 'auth'>

interface Person {
  handle: string
  name: string
  birthdate: string
  bio: string
  interests: string[]
  color: { r: number, g: number, b: number }
  friends?: { goals: string[] }
  dating?: Pick<DatingProfile, 'gender' | 'sexuality' | 'intent' | 'style'>
}

export const PEOPLE = [
  { handle: 'ada', name: 'Ada', birthdate: '2004-05-12', bio: 'CS junior. Coffee first, then code.', interests: ['Coffee', 'Gaming', 'Study'], color: { r: 214, g: 120, b: 92 },
    friends: { goals: ['Study partner', 'Coffee chats'] }, dating: { gender: 'Woman', sexuality: 'Straight', intent: 'Long-term relationship', style: 'Monogamy' } },
  { handle: 'ben', name: 'Ben', birthdate: '2003-11-02', bio: 'Runs the lake loop most mornings.', interests: ['Fitness', 'Outdoors', 'Coffee'], color: { r: 92, g: 140, b: 214 },
    friends: { goals: ['Running buddy'] }, dating: { gender: 'Man', sexuality: 'Straight', intent: 'Long-term, open to short', style: 'Monogamy' } },
  { handle: 'cleo', name: 'Cleo', birthdate: '2005-02-20', bio: 'Film club and late-night ramen.', interests: ['Movies', 'Food'], color: { r: 120, g: 180, b: 110 },
    friends: { goals: ['Movie nights'] } },
  { handle: 'dan', name: 'Dan', birthdate: '2002-08-30', bio: 'Pickup basketball, any day.', interests: ['Sports'], color: { r: 170, g: 110, b: 190 },
    friends: { goals: ['Pickup games'] } },
  { handle: 'eli', name: 'Eli', birthdate: '2004-01-17', bio: 'Photographs the campus at dawn.', interests: ['Photography', 'Art'], color: { r: 220, g: 190, b: 80 },
    friends: { goals: ['Photo walks'] } },
  { handle: 'fay', name: 'Fay', birthdate: '2003-06-09', bio: 'Music major. Ask me about vinyl.', interests: ['Music', 'Art'], color: { r: 80, g: 190, b: 180 },
    dating: { gender: 'Woman', sexuality: 'Bisexual', intent: 'Something casual', style: 'Exploring my relationship style' } },
  { handle: 'gus', name: 'Gus', birthdate: '2002-12-01', bio: 'Climbs at the rec center; bad at chess.', interests: ['Fitness', 'Gaming'], color: { r: 200, g: 140, b: 60 },
    dating: { gender: 'Man', sexuality: 'Straight', intent: 'Long-term relationship', style: 'Monogamy' } },
] as const satisfies readonly Person[]

export type Handle = typeof PEOPLE[number]['handle']
export const emailOf = (handle: string) => `${handle}@example.test`

/** A made-up portrait: a coloured square with a lighter circle. */
function portrait(color: Person['color'], shade = 0) {
  const background = { r: Math.max(0, color.r - shade), g: Math.max(0, color.g - shade), b: Math.max(0, color.b - shade) }
  const circle = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750"><circle cx="300" cy="320" r="170" fill="white" fill-opacity="0.45"/></svg>')
  return sharp({ create: { width: 600, height: 750, channels: 3, background } }).composite([{ input: circle }]).jpeg().toBuffer()
}

/** The database is not empty; nothing was written. */
export class SeedRefused extends Error {}

/** Seeds an empty database. Refuses one that has any user, and returns the ids of the people it made. */
export async function seedDevDatabase(deps: SeedDeps): Promise<Record<Handle, string>> {
  if (await deps.db.$count(users) > 0) throw new SeedRefused('The database already has users. Seed only an empty development database.')
  const context = await deps.auth.$context
  const ids = {} as Record<Handle, string>
  const request = () => ({ requestId: randomUUID() })

  for (const [index, person] of (PEOPLE as readonly Person[]).entries()) {
    const user = await context.internalAdapter.createUser({ email: emailOf(person.handle), emailVerified: true, name: '' }, { method: 'admin' })
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash(DEV_PASSWORD) })
    const id = user.id
    ids[person.handle as Handle] = id

    await onboard(deps, id, { username: person.handle, displayName: person.name, birthdate: person.birthdate })
    await saveProfile(deps, id, { username: person.handle, displayName: person.name, bio: person.bio, city: 'Stony Brook', interests: [...person.interests] })
    await addPhoto(deps, id, { expectedRevision: 0, ...request() }, await portrait(person.color))
    await addPhoto(deps, id, { expectedRevision: 1, ...request() }, await portrait(person.color, 40))

    // Spread around campus, a few hundred metres apart.
    const center = { latitude: CAMPUS.latitude + index * 0.002, longitude: CAMPUS.longitude - index * 0.002 }
    if (person.friends) {
      const area = await createLocation(deps, id, { ...request(), mode: 'friends', origin: 'map-pin', center, areaLabel: 'Stony Brook' })
      await saveFriendsPreferences(deps, id, { expectedRevision: 0, ageMin: 18, ageMax: 30, radiusMiles: 10, goals: [...person.friends.goals], searchLocationId: area.id })
      await startFriends(deps, id)
    }
    if (person.dating) {
      const area = await createLocation(deps, id, { ...request(), mode: 'dating', origin: 'map-pin', center, areaLabel: 'Stony Brook' })
      const profile: DatingProfile = { ...person.dating, heightInches: 66, visibility: { gender: true, sexuality: true, height: true }, clarifiedTargets: [] }
      await saveDatingPreferences(deps, id, { expectedRevision: 0, profile, search: { ageMin: 18, ageMax: 30, radiusMiles: 10, searchLocationId: area.id } })
      await setDatingEnabled(deps, id, { expectedRevision: 1, enabled: true })
    }
  }

  const { ada, ben, cleo, dan } = ids
  await saveSchedule(deps, ada, { expectedRevision: 0, timeZone: 'America/New_York', showAvailability: true })
  await saveAvailabilityWindows(deps, ada, [{ dayOfWeek: 2, startTime: '15:00:00', endTime: '18:00:00' }, { dayOfWeek: 4, startTime: '12:00:00', endTime: '14:00:00' }])
  await saveSchedule(deps, ben, { expectedRevision: 0, timeZone: 'America/New_York', showAvailability: true })
  await saveAvailabilityWindows(deps, ben, [{ dayOfWeek: 2, startTime: '16:00:00', endTime: '19:00:00' }])

  // Ada and Ben are connected and have talked; Cleo has asked Ada; Ada has blocked Dan.
  await requestFriend(deps, ben, ada)
  const { conversationId } = await acceptRequest(deps, ada, ben)
  for (const [from, body] of [[ben, 'Hey! Want to grab coffee before the lecture?'], [ada, 'Sure, Starbucks in the SAC at 10?'], [ben, 'See you there.']] as const) {
    await sendMessage(deps, from, conversationId!, { body, ...request() })
  }
  await requestFriend(deps, cleo, ada)
  await blockUser(deps, ada, dan)

  // Ada's Garden: the welcome balance, today's check-in and the profile reward, and one item placed.
  let garden = await runGardenCommand(deps, ada, { action: 'check-in', expectedRevision: 0, ...request() })
  garden = await runGardenCommand(deps, ada, { action: 'profile-reward', expectedRevision: garden.revision, ...request() })
  await runGardenCommand(deps, ada, { action: 'build', itemId: 'flowers', expectedRevision: garden.revision, ...request() })

  return ids
}
