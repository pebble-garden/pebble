import { and, asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { DatingRecommendationsSchema } from '../../../shared/dating-live.js'
import { blocks } from '../../src/blocks/schema.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { photos } from '../../src/photos/schema.js'
import { profileCustomizations, profileDetails } from '../../src/profile/schema.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { CAMPUS, createFixtures, milesNorth, turns, type TestUser } from '../fixtures.js'
import { crowd } from '../friends/crowd.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const PATH = '/api/dating/recommendations'
const recommend = (viewer: TestUser, body: Record<string, unknown> = {}) => h.request('POST', PATH, { token: viewer.token, body: { excludedIds: [], ...body } })
const shown = async (viewer: TestUser, body: Record<string, unknown> = {}) => ((await recommend(viewer, body)).body.candidates as { id: string }[]).map(card => card.id)
const photoIds = async (user: TestUser) => (await h.db.select({ id: photos.id }).from(photos).where(eq(photos.userId, user.id)).orderBy(asc(photos.position))).map(row => row.id)
const change = (user: TestUser, values: Partial<typeof datingProfiles.$inferInsert>) => h.db.update(datingProfiles).set(values).where(eq(datingProfiles.userId, user.id))
const expire = (locationId: string) => h.db.update(searchLocations)
  .set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, locationId))
async function alwaysFree(user: TestUser, timeZone: string, showAvailability: boolean) {
  await h.db.insert(scheduleSettings).values({ userId: user.id, revision: 1, timeZone, showAvailability })
  await h.db.insert(availabilityWindows).values(Array.from({ length: 7 }, (_, dayOfWeek) => ({ userId: user.id, dayOfWeek, startTime: '00:00:00', endTime: '24:00:00' })))
}

describe('POST /api/dating/recommendations', () => {
  it('needs a session', async () => {
    expect((await h.request('POST', PATH, { body: { excludedIds: [] } })).status).toBe(401)
  })

  it.each([
    ['more than 50 people to leave out', { excludedIds: Array.from({ length: 51 }, () => crypto.randomUUID()) }],
    ['the same person twice', { excludedIds: ['6f0f3c0e-3d0a-4c58-9d5c-0d3f4a1b2c3d', '6F0F3C0E-3D0A-4C58-9D5C-0D3F4A1B2C3D'] }],
    ['something that is not an id', { excludedIds: ['someone'] }],
    ['a batch of none', { limit: 0 }],
    ['a batch over ten', { limit: 11 }],
    ['a field it does not know', { mode: 'dating' }],
  ])('refuses %s', async (_name, body) => {
    const refused = await recommend(await f.dater(), body)
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
  })

  it.each([
    ['has Dating off', () => f.dater({ enabled: false })],
    ['has saved no Dating preferences', () => f.onboarded()],
    ['takes part in Friends only', () => f.friend()],
    ['has no photo', () => f.dater({ photo: false })],
    ['is 17', () => f.dater({ birthdate: turns(18, 1) })],
    ['has not said who they want to meet', () => f.dater({ gender: 'Nonbinary', sexuality: 'Queer' })],
    ['switched off Dating discovery', async () => {
      const user = await f.dater()
      await f.saveSettings(user, { datingDiscovery: false })
      return user
    }],
    ['has a search area that expired', async () => {
      const user = await f.onboarded()
      await expire((await f.inDating(user)).id)
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('refuses a viewer who %s', async (_name, make) => {
    await f.dater()
    const refused = await recommend(await make())
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('dating_setup_required')
  })

  it('answers nobody when nobody is around', async () => {
    const answer = await recommend(await f.dater())
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ candidates: [], algorithmVersion: 'dating-rules-v1' })
  })

  it('shows a card of someone Dating may show the viewer', async () => {
    const viewer = await f.dater()
    const person = await f.dater({ at: milesNorth(CAMPUS, 2.4), interests: ['Hiking', 'Coffee'] })
    await f.photo(person, 2)
    const [primary, second] = await photoIds(person)

    const answer = await recommend(viewer)
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({
      algorithmVersion: 'dating-rules-v1',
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
        intent: 'Long-term relationship',
        style: 'Monogamy',
        gender: null,
        sexuality: null,
        heightInches: null,
      }],
    })
    expect(DatingRecommendationsSchema.safeParse(answer.body).success).toBe(true)
  })

  it('shows gender, sexuality and height only when their owner shows them', async () => {
    const viewer = await f.dater()
    const [open, partly, closed] = [await f.dater(), await f.dater(), await f.dater()]
    await change(open, { heightInches: 70, showGender: true, showSexuality: true, showHeight: true })
    await change(partly, { heightInches: 64, showGender: false, showSexuality: true, showHeight: false })
    await change(closed, { heightInches: 61 })
    const cards = new Map(((await recommend(viewer)).body.candidates as { id: string, gender: unknown, sexuality: unknown, heightInches: unknown, intent: string, style: string }[])
      .map(({ id, gender, sexuality, heightInches, intent, style }) => [id, { gender, sexuality, heightInches, intent, style }]))
    const always = { intent: 'Long-term relationship', style: 'Monogamy' }
    expect(cards.get(open.id)).toEqual({ gender: 'Woman', sexuality: 'Bisexual', heightInches: 70, ...always })
    expect(cards.get(partly.id)).toEqual({ gender: null, sexuality: 'Bisexual', heightInches: null, ...always })
    expect(cards.get(closed.id)).toEqual({ gender: null, sexuality: null, heightInches: null, ...always })
  })

  it('shows the bio written for Dating in place of the main one, and the prompts meant for Dating', async () => {
    const viewer = await f.dater()
    const [withDatingBio, without] = [await f.dater({ interests: ['Art', 'Coffee', 'Zines'] }), await f.dater()]
    await h.db.insert(profileCustomizations).values({
      userId: withDatingBio.id, revision: 1, interestOrder: ['Zines'], datingBio: 'Looking for my person.',
      prompts: [
        { id: 'study-spot', answer: 'The library roof' },
        { id: 'currently', answer: 'Sourdough', audience: 'friends' },
        { id: 'campus-food', answer: 'Dumplings', audience: 'dating' },
        { id: 'first-date', answer: 'A long walk' },
      ],
    })
    const cards = new Map(((await recommend(viewer)).body.candidates as { id: string, bio: string, prompts: unknown, interests: string[] }[]).map(card => [card.id, card]))
    expect(cards.get(withDatingBio.id)).toMatchObject({
      bio: 'Looking for my person.',
      interests: ['Zines', 'Art', 'Coffee'],
      prompts: [{ id: 'study-spot', answer: 'The library roof' }, { id: 'campus-food', answer: 'Dumplings' }, { id: 'first-date', answer: 'A long walk' }],
    })
    expect(cards.get(without.id)!.bio).toBe('Here for coffee and long walks.')
  })

  it('shows each detail only when its owner shows it in Dating', async () => {
    const viewer = await f.dater()
    const [open, datingOnly, friendsOnly, hidden] = [await f.dater(), await f.dater(), await f.dater(), await f.dater()]
    const facts = { education: 'Marine biology', occupation: 'Barista', languages: ['English', 'Español'] }
    const all = { showEducation: true, showOccupation: true, showLanguages: true }
    const audience = (value: string) => ({ educationAudience: value, occupationAudience: value, languagesAudience: value })
    await h.db.insert(profileDetails).values([
      { userId: open.id, revision: 1, ...facts, ...all },
      { userId: datingOnly.id, revision: 1, ...facts, ...all },
      { userId: friendsOnly.id, revision: 1, ...facts, ...all },
      { userId: hidden.id, revision: 1, ...facts, showEducation: true, showOccupation: false, showLanguages: false },
    ])
    await h.db.insert(profileCustomizations).values([
      { userId: datingOnly.id, revision: 1, ...audience('dating') },
      { userId: friendsOnly.id, revision: 1, ...audience('friends') },
    ])
    const cards = new Map(((await recommend(viewer)).body.candidates as { id: string, details: unknown }[]).map(card => [card.id, card.details]))
    expect(cards.get(open.id)).toEqual(facts)
    expect(cards.get(datingOnly.id)).toEqual(facts)
    expect(cards.get(friendsOnly.id)).toEqual({ education: null, occupation: null, languages: [] })
    expect(cards.get(hidden.id)).toEqual({ education: 'Marine biology', occupation: null, languages: [] })
  })

  it('names a time both are free only when both allow it', async () => {
    const [viewer, person] = [await f.dater(), await f.dater()]
    await alwaysFree(viewer, 'America/New_York', true)
    await alwaysFree(person, 'Asia/Tokyo', true)
    expect((await recommend(viewer)).body.candidates[0].sharedAvailability).toMatchObject({ timeZone: 'America/New_York' })
    await h.db.update(scheduleSettings).set({ showAvailability: false }).where(eq(scheduleSettings.userId, viewer.id))
    expect((await recommend(viewer)).body.candidates[0].sharedAvailability).toBeNull()
  })

  it('never shows the viewer themself, nor anyone the client leaves out', async () => {
    const [viewer, a, b] = [await f.dater(), await f.dater(), await f.dater()]
    expect((await shown(viewer)).sort()).toEqual([a.id, b.id].sort())
    expect(await shown(viewer, { excludedIds: [a.id.toUpperCase()] })).toEqual([b.id])
    expect(await shown(viewer, { excludedIds: [a.id, b.id, viewer.id] })).toEqual([])
  })

  it.each([
    ['has Dating off', () => f.dater({ enabled: false })],
    ['takes part in Friends only', () => f.friend()],
    ['has no photo', () => f.dater({ photo: false })],
    ['has no interest', () => f.dater({ interests: [] })],
    ['is 17', () => f.dater({ birthdate: turns(18, 1) })],
    ['has not said who they want to meet', () => f.dater({ gender: 'Nonbinary', sexuality: 'Queer' })],
    ['left a detail empty', async () => {
      const user = await f.dater()
      await change(user, { intent: '' })
      return user
    }],
    ['is beyond the viewer\'s radius', () => f.dater({ at: milesNorth(CAMPUS, 12) })],
    ['has a radius that does not reach the viewer', () => f.dater({ at: milesNorth(CAMPUS, 6), radiusMiles: 5 })],
    ['is older than the viewer looks for', () => f.dater({ birthdate: turns(31) })],
    ['looks for people older than the viewer', () => f.dater({ ageMin: 25 })],
    ['is of a gender the viewer does not look for', () => f.dater({ gender: 'Man', sexuality: 'Bisexual' })],
    ['does not look for the viewer\'s gender', () => f.dater({ gender: 'Woman', sexuality: 'Straight' })],
    ['said they want to meet others than the viewer', () => f.dater({ gender: 'Woman', sexuality: 'Queer', clarifiedTargets: ['Man', 'Nonbinary'] })],
    ['switched off being discoverable', async () => {
      const user = await f.dater()
      await f.saveSettings(user, { discoverable: false })
      return user
    }],
    ['switched off Dating discovery', async () => {
      const user = await f.dater()
      await f.saveSettings(user, { datingDiscovery: false })
      return user
    }],
    ['is banned', async () => {
      const user = await f.dater()
      await f.ban(user)
      return user
    }],
    ['has a search area that expired', async () => {
      const user = await f.onboarded()
      await expire((await f.inDating(user)).id)
      return user
    }],
  ] as [string, () => Promise<TestUser>][])('does not show someone who %s', async (_name, make) => {
    const viewer = await f.dater({ gender: 'Woman', sexuality: 'Lesbian', radiusMiles: 10, ageMin: 18, ageMax: 30 })
    const [hidden, visible] = [await make(), await f.dater()]
    expect(await shown(viewer)).toEqual([visible.id])
    // The rule cuts both ways: whoever of them may still look does not find the viewer either.
    const reverse = await recommend(hidden)
    if (reverse.status === 200) expect(reverse.body.candidates.map((card: { id: string }) => card.id)).not.toContain(viewer.id)
  })

  it('matches people by who each of the two said they want to meet', async () => {
    const viewer = await f.dater({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman', 'Nonbinary'] })
    const woman = await f.dater({ gender: 'Woman', sexuality: 'Queer', clarifiedTargets: ['Nonbinary'] })
    const nonbinary = await f.dater({ gender: 'Nonbinary', sexuality: 'Pansexual', clarifiedTargets: ['Nonbinary'] })
    // A pansexual man looks for anyone, but the viewer does not look for men.
    await f.dater({ gender: 'Man', sexuality: 'Pansexual' })
    // A straight woman's words settle that she looks for men.
    await f.dater({ gender: 'Woman', sexuality: 'Straight' })
    expect((await shown(viewer)).sort()).toEqual([woman.id, nonbinary.id].sort())
  })

  it('shows neither side of a block the other', async () => {
    const [viewer, blockedByViewer, blockerOfViewer, other] = [await f.dater(), await f.dater(), await f.dater(), await f.dater()]
    await f.block(viewer, blockedByViewer)
    await f.block(blockerOfViewer, viewer)
    expect(await shown(viewer)).toEqual([other.id])
    expect(await shown(blockedByViewer)).not.toContain(viewer.id)
    expect(await shown(blockerOfViewer)).not.toContain(viewer.id)
  })

  it('does not show someone the viewer has asked, been asked by or is connected with, in either mode', async () => {
    const [viewer, asked, asking, match, friend, stranger] = [await f.dater(), await f.dater(), await f.dater(), await f.dater(), await f.dater(), await f.dater()]
    await f.request(viewer, asked, 'dating')
    await f.request(asking, viewer, 'dating')
    await f.connect(viewer, match, 'dating')
    await f.connect(friend, viewer, 'friends')
    expect(await shown(viewer)).toEqual([stranger.id])
    expect(await shown(asked)).not.toContain(viewer.id)
  })

  it('shows two people to each other again once a block that ended their connection is lifted', async () => {
    const [viewer, former] = [await f.dater(), await f.dater()]
    await f.connect(viewer, former, 'dating')
    await f.block(viewer, former)
    expect(await shown(viewer)).toEqual([])
    await h.db.delete(blocks).where(and(eq(blocks.blockerId, viewer.id), eq(blocks.blockedId, former.id)))
    expect(await shown(viewer)).toEqual([former.id])
  })

  it('puts people who look for the same kind of relationship first', async () => {
    const viewer = await f.dater()
    const [casual, unsure, open, same] = [await f.dater(), await f.dater(), await f.dater(), await f.dater()]
    await change(casual, { intent: 'Something casual' })
    await change(unsure, { intent: 'Still figuring it out' })
    await change(open, { intent: 'Long-term, open to short' })
    expect(await shown(viewer)).toEqual([same.id, open.id, unsure.id, casual.id])
  })

  it('weighs interests, free time and distance together', async () => {
    const viewer = await f.dater({ interests: ['Coffee', 'Hiking'] })
    const far = await f.dater({ interests: ['Coffee', 'Hiking'], at: milesNorth(CAMPUS, 8) })
    const near = await f.dater({ interests: ['Coffee', 'Hiking'], at: milesNorth(CAMPUS, 1) })
    const fewer = await f.dater({ interests: ['Coffee'] })
    const free = await f.dater({ interests: ['Coffee'] })
    const none = await f.dater({ interests: ['Chess'] })
    await alwaysFree(viewer, 'America/New_York', false)
    await alwaysFree(free, 'America/New_York', false)
    for (const person of [far, near, fewer, none]) await h.db.insert(scheduleSettings).values({ userId: person.id, revision: 1, timeZone: 'America/New_York', showAvailability: false })
    // Free time in common outweighs the second shared interest; of two alike, the nearer leads;
    // fewer interests in common come next, and none last.
    expect(await shown(viewer)).toEqual([free.id, near.id, far.id, fewer.id, none.id])
  })

  it('orders people who score the same by id', async () => {
    const viewer = await f.dater()
    const people = await Promise.all(Array.from({ length: 4 }, () => f.dater()))
    expect(await shown(viewer)).toEqual(people.map(person => person.id).sort((a, b) => a.localeCompare(b, 'en')))
  })

  it('answers ten cards unless asked for fewer, best first', async () => {
    const viewer = await f.dater({ interests: ['Coffee', 'Hiking'] })
    const best = await f.dater({ interests: ['Coffee', 'Hiking'] })
    const rest = (await crowd(h, 'dating', 12)).sort((a, b) => a.localeCompare(b, 'en'))
    const firstTen = [best.id, ...rest.slice(0, 9)]
    expect(await shown(viewer)).toEqual(firstTen)
    expect(await shown(viewer, { limit: 3 })).toEqual(firstTen.slice(0, 3))
    expect(await shown(viewer, { limit: 10, excludedIds: firstTen })).toEqual(rest.slice(9))
  })

  it('scores only the hundred nearest', async () => {
    const viewer = await f.dater({ interests: ['Coffee', 'Hiking'] })
    await crowd(h, 'dating', 100, { at: index => milesNorth(CAMPUS, 1 + index / 100), interests: () => ['Chess'] })
    const [behind] = await crowd(h, 'dating', 2, { at: () => milesNorth(CAMPUS, 3), interests: () => ['Coffee', 'Hiking'] })
    expect(await shown(viewer)).not.toContain(behind)
    const nearest = await f.dater({ at: milesNorth(CAMPUS, 0.5), interests: ['Coffee', 'Hiking'] })
    expect((await shown(viewer))[0]).toBe(nearest.id)
  })

  it('stops a user who asks too often', async () => {
    const viewer = await f.dater()
    for (let attempt = 0; attempt < 60; attempt++) await h.request('POST', PATH, { token: viewer.token, body: {} })
    const limited = await recommend(viewer)
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
  })
})
