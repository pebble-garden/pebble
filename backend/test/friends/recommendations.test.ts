import { and, asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { FriendsRecommendationsSchema } from '../../../shared/friends-discovery.js'
import { blocks } from '../../src/blocks/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { photos } from '../../src/photos/schema.js'
import { profileCustomizations, profileDetails } from '../../src/profile/schema.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { CAMPUS, createFixtures, milesNorth, turns, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'
import { crowd } from './crowd.js'

const h = createHarness()
const f = createFixtures(h)

const PATH = '/api/friends/recommendations'
const recommend = (viewer: TestUser, body: Record<string, unknown> = {}) => h.request('POST', PATH, { token: viewer.token, body: { excludedIds: [], ...body } })
const shown = async (viewer: TestUser, body: Record<string, unknown> = {}) => ((await recommend(viewer, body)).body.candidates as { id: string }[]).map(card => card.id)
const photoIds = async (user: TestUser) => (await h.db.select({ id: photos.id }).from(photos).where(eq(photos.userId, user.id)).orderBy(asc(photos.position))).map(row => row.id)
const expire = (locationId: string) => h.db.update(searchLocations)
  .set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, locationId))
const goals = (user: TestUser, values: string[]) => h.db.update(friendsPreferences).set({ goals: values }).where(eq(friendsPreferences.userId, user.id))
/** Free all day, every day, in a zone, and willing or not to have shared free time shown. */
async function alwaysFree(user: TestUser, timeZone: string, showAvailability: boolean) {
  await h.db.insert(scheduleSettings).values({ userId: user.id, revision: 1, timeZone, showAvailability })
  await h.db.insert(availabilityWindows).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ userId: user.id, dayOfWeek, startTime: '00:00:00', endTime: '24:00:00' })))
}

describe('POST /api/friends/recommendations', () => {
  it('needs a session', async () => {
    expect((await h.request('POST', PATH, { body: { excludedIds: [] } })).status).toBe(401)
  })

  it.each([
    ['more than 200 people to leave out', { excludedIds: Array.from({ length: 201 }, () => crypto.randomUUID()) }],
    ['the same person twice', { excludedIds: ['6f0f3c0e-3d0a-4c58-9d5c-0d3f4a1b2c3d', '6F0F3C0E-3D0A-4C58-9D5C-0D3F4A1B2C3D'] }],
    ['something that is not an id', { excludedIds: ['someone'] }],
    ['a batch of none', { limit: 0 }],
    ['a batch over ten', { limit: 11 }],
    ['a field it does not know', { mode: 'friends' }],
  ])('refuses %s', async (_name, body) => {
    const viewer = await f.friend()
    const refused = await recommend(viewer, body)
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
  })

  it('refuses a request without the list of people to leave out', async () => {
    const viewer = await f.friend()
    expect((await h.request('POST', PATH, { token: viewer.token, body: {} })).status).toBe(400)
  })

  it.each([
    ['has not started Friends', () => f.friend({ setupStarted: false })],
    ['has saved no preferences', () => f.onboarded()],
    ['has no photo', () => f.friend({ photo: false })],
    ['is 100', () => f.friend({ birthdate: turns(100) })],
    ['switched off Friends discovery', async () => {
      const user = await f.friend()
      await f.saveSettings(user, { friendsDiscovery: false })
      return user
    }],
    ['has a search area that expired', async () => {
      const user = await f.onboarded()
      await expire((await f.inFriends(user)).id)
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('refuses a viewer who %s', async (_name, make) => {
    await f.friend()
    const refused = await recommend(await make())
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('friends_setup_required')
  })

  it('answers nobody when nobody is around', async () => {
    const answer = await recommend(await f.friend())
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ candidates: [], algorithmVersion: 'friends-rules-v1' })
  })

  it('shows a card of someone Friends may show the viewer', async () => {
    const viewer = await f.friend()
    const person = await f.friend({ at: milesNorth(CAMPUS, 2.4), interests: ['Hiking', 'Coffee'] })
    await f.photo(person, 2)
    const [primary, second] = await photoIds(person)

    const answer = await recommend(viewer)
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({
      algorithmVersion: 'friends-rules-v1',
      candidates: [{
        id: person.id,
        // Nobody on a card is yet a contact or part of a request, so nobody's name may be shown.
        displayName: null,
        photoId: primary,
        age: 21,
        city: 'Stony Brook',
        bio: 'Here for coffee and long walks.',
        interests: ['Coffee', 'Hiking'],
        details: { education: null, occupation: null, languages: [] },
        prompts: [],
        photoIds: [primary, second],
        areaDistanceMiles: 3,
        sharedAvailability: null,
      }],
    })
    expect(FriendsRecommendationsSchema.safeParse(answer.body).success).toBe(true)
  })

  it('never shows the viewer themself, nor anyone the client leaves out', async () => {
    const [viewer, a, b] = [await f.friend(), await f.friend(), await f.friend()]
    expect((await shown(viewer)).sort()).toEqual([a.id, b.id].sort())
    expect(await shown(viewer, { excludedIds: [a.id.toUpperCase()] })).toEqual([b.id])
    expect(await shown(viewer, { excludedIds: [a.id, b.id, viewer.id] })).toEqual([])
  })

  it.each([
    ['has not started Friends', () => f.friend({ setupStarted: false })],
    ['has no photo', () => f.friend({ photo: false })],
    ['has no interest', () => f.friend({ interests: [] })],
    ['is 100', () => f.friend({ birthdate: turns(100) })],
    ['is beyond the viewer\'s radius', () => f.friend({ at: milesNorth(CAMPUS, 12) })],
    ['has a radius that does not reach the viewer', () => f.friend({ at: milesNorth(CAMPUS, 6), radiusMiles: 5 })],
    ['is older than the viewer looks for', () => f.friend({ birthdate: turns(31) })],
    ['looks for people older than the viewer', () => f.friend({ ageMin: 25 })],
    ['switched off being discoverable', async () => {
      const user = await f.friend()
      await f.saveSettings(user, { discoverable: false })
      return user
    }],
    ['switched off Friends discovery', async () => {
      const user = await f.friend()
      await f.saveSettings(user, { friendsDiscovery: false })
      return user
    }],
    ['is banned', async () => {
      const user = await f.friend()
      await f.ban(user)
      return user
    }],
    ['has a search area that expired', async () => {
      const user = await f.onboarded()
      await expire((await f.inFriends(user)).id)
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('does not show someone who %s', async (_name, make) => {
    const viewer = await f.friend({ radiusMiles: 10, ageMin: 18, ageMax: 30 })
    const [hidden, visible] = [await make(), await f.friend()]
    expect(await shown(viewer)).toEqual([visible.id])
    // The rule cuts both ways: whoever of them may still look does not find the viewer either.
    const reverse = await recommend(hidden)
    if (reverse.status === 200) expect(reverse.body.candidates.map((card: { id: string }) => card.id)).not.toContain(viewer.id)
  })

  it('shows neither side of a block the other', async () => {
    const [viewer, blockedByViewer, blockerOfViewer, other] = [await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    await f.block(viewer, blockedByViewer)
    await f.block(blockerOfViewer, viewer)
    expect(await shown(viewer)).toEqual([other.id])
    expect(await shown(blockedByViewer)).not.toContain(viewer.id)
    expect(await shown(blockerOfViewer)).not.toContain(viewer.id)
  })

  it('does not show someone the viewer has asked, been asked by or is connected with', async () => {
    const [viewer, asked, asking, contact, datingMatch, stranger] = [await f.friend(), await f.friend(), await f.friend(), await f.friend(), await f.friend(), await f.friend()]
    await f.request(viewer, asked)
    await f.request(asking, viewer)
    await f.connect(viewer, contact)
    await f.connect(datingMatch, viewer, 'dating')
    expect(await shown(viewer)).toEqual([stranger.id])
    expect(await shown(asked)).not.toContain(viewer.id)
  })

  it('shows two people to each other again once a block that ended their connection is lifted', async () => {
    const [viewer, former] = [await f.friend(), await f.friend()]
    await f.connect(viewer, former)
    await f.block(viewer, former)
    expect(await shown(viewer)).toEqual([])
    await h.db.delete(blocks).where(and(eq(blocks.blockerId, viewer.id), eq(blocks.blockedId, former.id)))
    expect(await shown(viewer)).toEqual([former.id])
    expect(await shown(former)).toEqual([viewer.id])
  })

  it('puts people with more interests in common first', async () => {
    const viewer = await f.friend({ interests: ['Coffee', 'Hiking'] })
    const none = await f.friend({ interests: ['Chess'] })
    const all = await f.friend({ interests: ['Hiking', 'Coffee'] })
    const half = await f.friend({ interests: ['coffee'] })
    expect(await shown(viewer)).toEqual([all.id, half.id, none.id])
  })

  it('puts people who want the same from Friends first, then the nearer of two', async () => {
    const viewer = await f.friend()
    await goals(viewer, ['Study partners', 'Gym buddy'])
    const far = await f.friend({ at: milesNorth(CAMPUS, 8) })
    const near = await f.friend({ at: milesNorth(CAMPUS, 1) })
    const sameGoals = await f.friend({ at: milesNorth(CAMPUS, 8) })
    const otherGoals = await f.friend({ at: milesNorth(CAMPUS, 1) })
    await goals(sameGoals, ['gym buddy', 'Study  partners'])
    await goals(otherGoals, ['Hiking group'])
    // Goals that agree outweigh the distance; without goals to compare, the nearer comes first;
    // goals that disagree come last.
    expect(await shown(viewer)).toEqual([sameGoals.id, near.id, far.id, otherGoals.id])
  })

  it('puts people with more free time in common first', async () => {
    const [viewer, never, often] = [await f.friend(), await f.friend(), await f.friend()]
    await alwaysFree(viewer, 'America/New_York', false)
    await alwaysFree(often, 'Europe/Berlin', false)
    await h.db.insert(scheduleSettings).values({ userId: never.id, revision: 1, timeZone: 'America/New_York', showAvailability: false })
    expect(await shown(viewer)).toEqual([often.id, never.id])
  })

  it('orders people who score the same by id', async () => {
    const viewer = await f.friend()
    const people = await Promise.all(Array.from({ length: 4 }, () => f.friend()))
    expect(await shown(viewer)).toEqual(people.map(person => person.id).sort())
  })

  it('answers ten cards unless asked for fewer, best first', async () => {
    const viewer = await f.friend({ interests: ['Coffee', 'Hiking'] })
    const best = await f.friend({ interests: ['Coffee', 'Hiking'] })
    const rest = await crowd(h, 'friends', 12)
    const firstTen = [best.id, ...[...rest].sort().slice(0, 9)]
    expect(await shown(viewer)).toEqual(firstTen)
    expect(await shown(viewer, { limit: 3 })).toEqual(firstTen.slice(0, 3))
    expect(await shown(viewer, { limit: 10, excludedIds: firstTen })).toEqual([...rest].sort().slice(9))
  })

  it('scores only the hundred nearest', async () => {
    const viewer = await f.friend({ interests: ['Coffee', 'Hiking'] })
    // The hundred nearest share nothing with the viewer; two just behind them share everything.
    await crowd(h, 'friends', 100, { at: index => milesNorth(CAMPUS, 1 + index / 100), interests: () => ['Chess'] })
    const [behind] = await crowd(h, 'friends', 2, { at: () => milesNorth(CAMPUS, 3), interests: () => ['Coffee', 'Hiking'] })
    expect(await shown(viewer)).not.toContain(behind)
    const nearest = await f.friend({ at: milesNorth(CAMPUS, 0.5), interests: ['Coffee', 'Hiking'] })
    expect((await shown(viewer))[0]).toBe(nearest.id)
  })

  it('shows each detail only when its owner shows it in Friends', async () => {
    const viewer = await f.friend()
    const [open, friendsOnly, datingOnly, hidden, blank] = await Promise.all(Array.from({ length: 5 }, () => f.friend()))
    const facts = { education: 'Marine biology', occupation: 'Barista', languages: ['English', 'Español'] }
    const all = { showEducation: true, showOccupation: true, showLanguages: true }
    const audience = (value: string) => ({ educationAudience: value, occupationAudience: value, languagesAudience: value })
    await h.db.insert(profileDetails).values([
      { userId: open!.id, revision: 1, ...facts, ...all },
      { userId: friendsOnly!.id, revision: 1, ...facts, ...all },
      { userId: datingOnly!.id, revision: 1, ...facts, ...all },
      { userId: hidden!.id, revision: 1, ...facts, showEducation: false, showOccupation: true, showLanguages: false },
      { userId: blank!.id, revision: 1, education: '', occupation: '', languages: [], ...all },
    ])
    await h.db.insert(profileCustomizations).values([
      { userId: friendsOnly!.id, revision: 1, ...audience('friends') },
      { userId: datingOnly!.id, revision: 1, ...audience('dating') },
    ])
    const cards = new Map(((await recommend(viewer)).body.candidates as { id: string, details: unknown }[]).map(card => [card.id, card.details]))
    expect(cards.get(open!.id)).toEqual(facts)
    expect(cards.get(friendsOnly!.id)).toEqual(facts)
    expect(cards.get(datingOnly!.id)).toEqual({ education: null, occupation: null, languages: [] })
    expect(cards.get(hidden!.id)).toEqual({ education: null, occupation: 'Barista', languages: [] })
    expect(cards.get(blank!.id)).toEqual({ education: null, occupation: null, languages: [] })
  })

  it('shows the main bio, the prompts meant for Friends, and interests with the chosen ones first', async () => {
    const viewer = await f.friend()
    const person = await f.friend({ interests: ['Art', 'Coffee', 'Zines'] })
    await h.db.insert(profileCustomizations).values({
      userId: person.id, revision: 1, interestOrder: ['Zines', 'Gone', 'Art'], datingBio: 'Only for Dating.',
      prompts: [
        { id: 'study-spot', answer: 'The library roof' },
        { id: 'currently', answer: 'Sourdough', audience: 'friends' },
        { id: 'campus-food', answer: 'Dumplings', audience: 'dating' },
        { id: 'first-date', answer: 'A long walk' },
      ],
    })
    const [card] = (await recommend(viewer)).body.candidates
    expect(card.bio).toBe('Here for coffee and long walks.')
    expect(card.interests).toEqual(['Zines', 'Art', 'Coffee'])
    expect(card.prompts).toEqual([{ id: 'study-spot', answer: 'The library roof' }, { id: 'currently', answer: 'Sourdough' }])
  })

  it('names a time both are free only when both allow it', async () => {
    const [viewer, person] = [await f.friend(), await f.friend()]
    await alwaysFree(viewer, 'America/New_York', true)
    await alwaysFree(person, 'Europe/Berlin', true)
    const [card] = (await recommend(viewer)).body.candidates
    expect(card.sharedAvailability).toMatchObject({ timeZone: 'America/New_York' })
    expect(['late night', 'morning', 'afternoon', 'evening']).toContain(card.sharedAvailability.period)

    await h.db.update(scheduleSettings).set({ showAvailability: false }).where(eq(scheduleSettings.userId, person.id))
    expect((await recommend(viewer)).body.candidates[0].sharedAvailability).toBeNull()
    expect((await recommend(person)).body.candidates[0].sharedAvailability).toBeNull()
  })

  it('says nothing of what only Dating shows', async () => {
    const [viewer, person] = [await f.friend(), await f.friend()]
    await f.inDating(person)
    const [card] = (await recommend(viewer)).body.candidates
    expect(Object.keys(card).sort()).toEqual(['age', 'areaDistanceMiles', 'bio', 'city', 'details', 'displayName', 'id', 'interests', 'photoId', 'photoIds', 'prompts', 'sharedAvailability'])
  })

  it('stops a user who asks too often', async () => {
    const viewer = await f.friend()
    for (let attempt = 0; attempt < 60; attempt++) await h.request('POST', PATH, { token: viewer.token, body: {} })
    const limited = await recommend(viewer)
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
  })
})
