import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { EventPicksSchema, type EventPicks } from '../../../shared/event-picks.js'
import { connections } from '../../src/connections/schema.js'
import { events } from '../../src/events/schema.js'
import { rateLimits } from '../../src/http/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profileInterests } from '../../src/profile/schema.js'
import { CAMPUS, createFixtures, milesNorth, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000)
const UNAVAILABLE = { error: { code: 'not_found', message: 'This conversation or connection is unavailable.' } }

let nextExternalId = 0
/** A concert two days ahead, with no place, unless told otherwise. */
async function event(values: Partial<typeof events.$inferInsert> = {}) {
  const [row] = await h.db.insert(events).values({ title: 'Jazz night', source: 'test', externalId: String(++nextExternalId), startsAt: inHours(48), ...values }).returning()
  return row!
}

const picksFor = (viewer: TestUser, conversationId: string) => h.request('GET', `/api/event-picks/${conversationId}`, { token: viewer.token })
const titles = (body: EventPicks) => body.picks.map(pick => pick.event.title)

/** Two people who both like music, connected, with their chat. */
async function musicLovers() {
  const viewer = await f.onboarded({ interests: ['Music'] })
  const peer = await f.onboarded({ interests: ['Music'] })
  return { viewer, peer, conversationId: await f.connect(viewer, peer) }
}

describe('GET /api/event-picks/:conversationId', () => {
  it('needs a session', async () => {
    const { conversationId } = await musicLovers()
    expect((await h.request('GET', `/api/event-picks/${conversationId}`)).status).toBe(401)
  })

  it('picks events for the two people of a chat and says why, to each in their own terms', async () => {
    const viewer = await f.onboarded({ interests: ['Music', 'Chess'] })
    const peer = await f.onboarded({ interests: ['Food', 'music'] })
    const conversationId = await f.connect(viewer, peer)
    const jazz = await event({
      title: 'Jazz night', description: 'Bring a friend.', category: 'Concert', endsAt: inHours(50), locationName: 'Staller Center', address: '100 Nicolls Rd',
      city: 'Stony Brook', location: CAMPUS, imageUrl: 'https://images.example.test/jazz.png', sourceUrl: 'https://source.example.test/jazz',
    })
    await event({ title: 'Chess and pizza', startsAt: inHours(49) })
    await event({ title: 'Chess club', startsAt: inHours(50) })
    await event({ title: 'Pottery for beginners' })

    const mine = await picksFor(viewer, conversationId)

    expect(mine.status).toBe(200)
    expect(EventPicksSchema.parse(mine.body)).toEqual(mine.body)
    expect(mine.body).toEqual({
      algorithmVersion: 'event-picks-v1',
      picks: [
        {
          event: {
            id: jazz.id, title: 'Jazz night', description: 'Bring a friend.', category: 'Concert', startsAt: jazz.startsAt!.toISOString(), endsAt: jazz.endsAt!.toISOString(),
            locationName: 'Staller Center', address: '100 Nicolls Rd', city: 'Stony Brook', imageUrl: 'https://images.example.test/jazz.png',
            source: 'test', sourceUrl: 'https://source.example.test/jazz', status: 'active', distanceMiles: null,
          },
          reason: { kind: 'shared', viewerInterest: 'Music', peerInterest: 'music' },
        },
        { event: expect.objectContaining({ title: 'Chess and pizza' }), reason: { kind: 'both', viewerInterest: 'Chess', peerInterest: 'Food' } },
        { event: expect.objectContaining({ title: 'Chess club' }), reason: { kind: 'viewer', viewerInterest: 'Chess', peerInterest: null } },
      ],
    })

    const theirs = await picksFor(peer, conversationId)
    expect(theirs.body.picks.map((pick: EventPicks['picks'][number]) => [pick.event.title, pick.reason])).toEqual([
      ['Jazz night', { kind: 'shared', viewerInterest: 'music', peerInterest: 'Music' }],
      ['Chess and pizza', { kind: 'both', viewerInterest: 'Food', peerInterest: 'Chess' }],
      ['Chess club', { kind: 'peer', viewerInterest: null, peerInterest: 'Chess' }],
    ])
  })

  it('answers with no picks when nothing suits the two', async () => {
    const { viewer, conversationId } = await musicLovers()
    await event({ title: 'Pottery for beginners' })

    expect((await picksFor(viewer, conversationId)).body).toEqual({ picks: [], algorithmVersion: 'event-picks-v1' })
  })

  it('picks at most three events, no two of one category', async () => {
    const { viewer, conversationId } = await musicLovers()
    await event({ title: 'Jazz night', category: 'Concert', startsAt: inHours(10) })
    await event({ title: 'Choir evening', category: 'Concert', startsAt: inHours(11) })
    await event({ title: 'Karaoke', startsAt: inHours(12) })
    await event({ title: 'Open mic', startsAt: inHours(13) })
    await event({ title: 'Recital', startsAt: inHours(14) })

    expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz night', 'Karaoke', 'Open mic'])
  })

  it('considers only events that are still to come, within two weeks, and taking place', async () => {
    const { viewer, conversationId } = await musicLovers()
    await event({ title: 'Jazz under way', startsAt: inHours(-1), endsAt: inHours(2) })
    await event({ title: 'Jazz in three weeks', startsAt: inHours(21 * 24) })
    await event({ title: 'Jazz some day', startsAt: null, endsAt: inHours(48) })
    for (const status of ['cancelled', 'inactive', 'postponed', 'offsale']) await event({ title: `Jazz ${status}`, status })
    await event({ title: 'Jazz rescheduled', status: 'rescheduled' })
    await event({ title: 'Jazz in thirteen days', startsAt: inHours(13 * 24) })

    expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz rescheduled', 'Jazz in thirteen days'])
  })

  describe('with search areas', () => {
    it('leaves out an event outside the area of either person, and keeps one whose place is unknown', async () => {
      const viewer = await f.friend({ interests: ['Music'], radiusMiles: 5 })
      const peer = await f.friend({ interests: ['Music'], at: milesNorth(CAMPUS, 8), radiusMiles: 5 })
      const conversationId = await f.connect(viewer, peer)
      await event({ title: 'Jazz between the two', location: milesNorth(CAMPUS, 4), startsAt: inHours(10) })
      await event({ title: 'Jazz near the viewer only', location: milesNorth(CAMPUS, 1), startsAt: inHours(11) })
      await event({ title: 'Jazz near the peer only', location: milesNorth(CAMPUS, 9), startsAt: inHours(12) })
      await event({ title: 'Jazz somewhere', startsAt: inHours(13) })

      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz somewhere', 'Jazz between the two'])
      expect(titles((await picksFor(peer, conversationId)).body)).toEqual(['Jazz somewhere', 'Jazz between the two'])
    })

    it('prefers the event nearer to both', async () => {
      const viewer = await f.friend({ interests: ['Music'], radiusMiles: 10 })
      const peer = await f.friend({ interests: ['Music'], radiusMiles: 10 })
      const conversationId = await f.connect(viewer, peer)
      await event({ title: 'Jazz far', location: milesNorth(CAMPUS, 8) })
      await event({ title: 'Jazz near', location: milesNorth(CAMPUS, 1) })

      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz near', 'Jazz far'])
    })

    it('applies no area for a person who has none', async () => {
      const viewer = await f.friend({ interests: ['Music'], radiusMiles: 5 })
      const peer = await f.onboarded({ interests: ['Music'] })
      const conversationId = await f.connect(viewer, peer)
      await event({ title: 'Jazz nearby', location: milesNorth(CAMPUS, 3) })
      await event({ title: 'Jazz far away', location: milesNorth(CAMPUS, 30) })

      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz nearby'])
    })

    it('uses a person\'s Friends area, and their Dating area only when they have no Friends area', async () => {
      const viewer = await f.onboarded({ interests: ['Music'] })
      await f.inFriends(viewer, { radiusMiles: 40 })
      await f.inDating(viewer, { radiusMiles: 2 })
      const peer = await f.dater({ interests: ['Music'], radiusMiles: 20 })
      const conversationId = await f.connect(viewer, peer, 'dating')
      await event({ title: 'Jazz ten miles out', location: milesNorth(CAMPUS, 10) })
      await event({ title: 'Jazz thirty miles out', location: milesNorth(CAMPUS, 30), startsAt: inHours(49) })

      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz ten miles out'])
    })

    it('measures to the tenth of a mile', async () => {
      const viewer = await f.friend({ interests: ['Music'], radiusMiles: 5 })
      const peer = await f.onboarded({ interests: ['Music'] })
      const conversationId = await f.connect(viewer, peer)
      await event({ title: 'Jazz a few steps past the edge', location: milesNorth(CAMPUS, 5.02) })
      await event({ title: 'Jazz well past the edge', location: milesNorth(CAMPUS, 5.2) })

      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz a few steps past the edge'])
    })

    it('does not use an area that is no longer usable', async () => {
      const viewer = await f.onboarded({ interests: ['Music'] })
      const area = await f.inFriends(viewer, { radiusMiles: 5 })
      const peer = await f.onboarded({ interests: ['Music'] })
      const conversationId = await f.connect(viewer, peer)
      await event({ title: 'Jazz far away', location: milesNorth(CAMPUS, 30) })
      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual([])

      await h.db.update(searchLocations).set({ createdAt: inHours(-2), expiresAt: inHours(-1) }).where(eq(searchLocations.id, area.id))
      expect(titles((await picksFor(viewer, conversationId)).body)).toEqual(['Jazz far away'])
    })
  })

  it('reads every interest of a person, however many they have', async () => {
    const viewer = await f.onboarded({ interests: ['Music'] })
    const peer = await f.onboarded({ interests: [] })
    await h.db.insert(profileInterests).values(Array.from({ length: 30 }, (_, index) => ({ userId: peer.id, label: index === 29 ? 'Zumba' : `Interest ${index}` })))
    const conversationId = await f.connect(viewer, peer)
    await event({ title: 'Zumba party' })

    const picks = await picksFor(viewer, conversationId)
    expect(picks.status).toBe(200)
    expect(picks.body.picks).toMatchObject([{ reason: { kind: 'peer', viewerInterest: null, peerInterest: 'Zumba' } }])
  })

  it('names the first of several matching interests by the order of their characters', async () => {
    const viewer = await f.onboarded({ interests: ['jazz', 'Music'] })
    const peer = await f.onboarded({ interests: ['Chess'] })
    const conversationId = await f.connect(viewer, peer)
    await event({ title: 'Jazz night' })

    // Capitals come before small letters, wherever the database runs.
    expect((await picksFor(viewer, conversationId)).body.picks[0].reason).toEqual({ kind: 'viewer', viewerInterest: 'Music', peerInterest: null })
  })

  describe('refuses', () => {
    it('someone who is not in the chat, as if it were not there', async () => {
      const { conversationId } = await musicLovers()
      const stranger = await f.onboarded({ interests: ['Music'] })
      await event()

      const refused = await picksFor(stranger, conversationId)
      expect(refused.status).toBe(404)
      expect(refused.body).toEqual(UNAVAILABLE)
    })

    it('a chat that does not exist', async () => {
      const { viewer } = await musicLovers()
      const refused = await picksFor(viewer, crypto.randomUUID())
      expect(refused.status).toBe(404)
      expect(refused.body).toEqual(UNAVAILABLE)
    })

    it('both people once one has blocked the other', async () => {
      const { viewer, peer, conversationId } = await musicLovers()
      await event()
      await f.block(peer, viewer)

      for (const person of [viewer, peer]) {
        const refused = await picksFor(person, conversationId)
        expect(refused.status).toBe(404)
        expect(refused.body).toEqual(UNAVAILABLE)
      }
    })

    it('both people once they are no longer connected', async () => {
      const { viewer, peer, conversationId } = await musicLovers()
      await event()
      await h.db.delete(connections)

      for (const person of [viewer, peer]) expect((await picksFor(person, conversationId)).status).toBe(404)
    })

    it('a pair whose request has not been accepted', async () => {
      const { viewer, peer, conversationId } = await musicLovers()
      await h.db.update(connections).set({ status: 'pending', respondedAt: null })

      for (const person of [viewer, peer]) expect((await picksFor(person, conversationId)).status).toBe(404)
    })

    it('an id that is not one', async () => {
      const { viewer } = await musicLovers()
      const refused = await picksFor(viewer, 'not-an-id')
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    })

    it('more than 120 requests in fifteen minutes from one person', async () => {
      const { viewer, peer, conversationId } = await musicLovers()
      await h.db.insert(rateLimits).values({ key: `event-picks.list:${viewer.id}`, windowStart: new Date(), count: 119 })

      expect((await picksFor(viewer, conversationId)).status).toBe(200)
      const limited = await picksFor(viewer, conversationId)
      expect(limited.status).toBe(429)
      expect(limited.body.error.code).toBe('rate_limited')
      expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
      expect((await picksFor(peer, conversationId)).status).toBe(200)
    })
  })
})
