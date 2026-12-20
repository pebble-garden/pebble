import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../../src/conversations/schema.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { eventPhotoLookups, eventSources, events, ingestionRuns } from '../../src/events/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { gardenLedger, gardenWallets } from '../../src/garden/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { pushDevices } from '../../src/push/schema.js'
import { reports } from '../../src/reports/schema.js'
import { datingTargetColumns } from '../../src/rules/dating.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { usageDays, usagePresence } from '../../src/usage/schema.js'
import { createHarness } from '../harness.js'
import { OLD_PASSWORD, createLegacy } from './legacy.js'

const h = createHarness()
const legacy = createLegacy()

const DAY = 24 * 60 * 60 * 1000
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY)
// Two users in the order the old and the new tables store a pair: the smaller id first.
const PAIR = ['10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'] as const

async function signIn(email: string) {
  const signedIn = await h.request('POST', '/api/auth/sign-in/email', { body: { email: email.toLowerCase(), password: OLD_PASSWORD } })
  expect(signedIn.status).toBe(200)
  return signedIn.headers.get('set-auth-token')!
}

/** A ref, its assertion and the preferences of `mode` that point at it. */
async function oldSearchArea(userId: string, mode: 'friends' | 'dating', options: { method?: string, source?: string, label?: string, expiresAt?: Date, mapOrigin?: string, placeId?: string, usable?: boolean } = {}) {
  const { method = 'selected-area', source = 'temporary', label = 'Stony Brook', expiresAt = daysFromNow(20), mapOrigin = 'map-pin', placeId, usable = true } = options
  const id = crypto.randomUUID()
  await legacy.insert(`public.${mode}_search_location_refs`, { id, user_id: userId, source, area_label: label, latitude: 40.9126, longitude: -73.1234, usable })
  await legacy.insert('location_private.assertions', {
    mode, id, actor_id: userId, method, issued_at: daysFromNow(-2), expires_at: expiresAt,
    place_id: method === 'geocoded-area' ? placeId : null, accuracy_meters: method === 'device-reported' ? 25 : null,
  })
  if (method === 'selected-area') await legacy.insert('location_private.map_selections', { mode, id, origin: mapOrigin })
  const searchArea = source === 'home' ? { source, resolvedLocationRef: id } : { source, areaLabel: label, resolvedLocationRef: id }
  if (mode === 'friends') {
    await legacy.insert('public.friends_search_preferences', { user_id: userId, revision: 2, setup_started: true, preferences: { ageMin: 18, ageMax: 30, radiusMiles: 10, goals: ['Study partner'], searchArea } })
  } else {
    await legacy.insert('public.dating_owner_aggregates', {
      user_id: userId, profile_revision: 3, search_revision: 5,
      profile: { gender: 'Woman', sexuality: 'Straight', intent: 'Something casual', style: 'Monogamy', heightInches: 66, visibility: { gender: true, sexuality: false, height: true }, clarifiedTargets: [], enabled: true },
      search: { ageMin: 20, ageMax: 28, radiusMiles: 15, searchArea },
    })
  }
  return id
}

describe('the legacy import: the Garden and usage', () => {
  it('copies the wallet and its ledger, and the Garden shows the old balance', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('garden_private.wallets', { owner: member.id, balance: 390, revision: 4, owned: JSON.stringify(['fern']), unlocks: '[]', positions: { fern: { x: 10, y: 20 } }, costs: { fern: 50 }, undo: '[]' })
    for (const [key, amount] of [['welcome', 300], ['daily:2026-11-18', 20], ['profile', 100], ['action:5c6f0a39-0d33-4a8e-b6f5-1b0f3f6f2a10', -50], ['daily:2026-11-19', 20]] as const) {
      await legacy.insert('garden_private.ledger', { owner: member.id, key, amount })
    }
    await legacy.insert('usage_private.daily', { user_id: member.id, day: '2026-11-18', seconds: 600, profile_opens: 3 })
    await legacy.insert('usage_private.presence', { user_id: member.id, last_beat: new Date('2026-11-18T12:00:00Z') })
    const report = await legacy.run()

    expect((await h.db.select().from(gardenWallets))[0]).toMatchObject({ balance: 390, revision: 4, owned: ['fern'], unlocks: [], positions: { fern: { x: 10, y: 20 } }, costs: { fern: 50 } })
    expect(await h.db.$count(gardenLedger)).toBe(5)
    const garden = await h.request('GET', '/api/garden', { token: await signIn(member.email) })
    expect(garden.status).toBe(200)
    expect(garden.body).toMatchObject({ balance: 390, revision: 4, owned: ['fern'] })
    expect((await h.db.select().from(usageDays))[0]).toMatchObject({ day: '2026-11-18', seconds: 600, profileOpens: 3 })
    expect(await h.db.$count(usagePresence)).toBe(1)
    expect(report.notes).toEqual([])
  })

  it('notes a wallet whose balance the old data already did not match to its ledger, and copies it as it is', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('garden_private.wallets', { owner: member.id, balance: 500, revision: 1, owned: '[]', unlocks: '[]', positions: {}, costs: {}, undo: '[]' })
    await legacy.insert('garden_private.ledger', { owner: member.id, key: 'welcome', amount: 300 })
    const report = await legacy.run()
    expect(report.notes).toEqual([`garden wallet ${member.id}: balance 500 differs from its ledger sum 300 in the old data; both are copied as they are`])
    expect((await h.db.select().from(gardenWallets))[0]!.balance).toBe(500)
  })
})

describe('the legacy import: blocks and reports', () => {
  it('copies blocks, leaves out a block on oneself and dates an undated one at the import', async () => {
    const [a, b] = [await legacy.oldMember(), await legacy.oldMember()]
    await legacy.insert('public.blocks', { blocker_id: a.id, blocked_id: b.id, created_at: new Date('2026-10-01T00:00:00Z') })
    await legacy.insert('public.blocks', { blocker_id: b.id, blocked_id: a.id, created_at: null })
    await legacy.insert('public.blocks', { blocker_id: a.id, blocked_id: a.id })
    const before = Date.now()
    await legacy.run()

    const rows = await h.db.select().from(blocks)
    expect(rows).toHaveLength(2)
    expect(rows.find(row => row.blockerId === a.id)!.createdAt.toISOString()).toBe('2026-10-01T00:00:00.000Z')
    expect(rows.find(row => row.blockerId === b.id)!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000)
  })

  it('keeps a report whose target is gone, clears the author who is not carried over and leaves out one on oneself', async () => {
    const reporter = await legacy.oldMember()
    const gone = await legacy.oldUser({ deleted_at: new Date() })
    const target = crypto.randomUUID()
    const report = (actor: string, about: string) => legacy.insert('safety_private.reports', { actor_id: actor, request_id: crypto.randomUUID(), target_id: about, reason: 'Harassment', context: 'Rude.' })
    await report(reporter.id, target)
    await report(gone.id, reporter.id)
    await report(reporter.id, reporter.id)
    await legacy.run()

    const rows = await h.db.select().from(reports).orderBy(asc(reports.targetId))
    expect(rows.map(row => [row.reporterId, row.targetId]).sort()).toEqual([[null, reporter.id], [reporter.id, target]].sort())
  })
})

describe('the legacy import: search areas, Friends and Dating', () => {
  it('carries an area chosen on the map with its expiry, and the Friends preferences that point at it', async () => {
    const member = await legacy.oldMember()
    const id = await oldSearchArea(member.id, 'friends')
    await legacy.run()

    const [location] = await h.db.select().from(searchLocations)
    expect(location).toMatchObject({ id, userId: member.id, mode: 'friends', origin: 'map-pin', areaLabel: 'Stony Brook', location: { latitude: 40.9126, longitude: -73.1234 }, requestId: null })
    expect(location!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 19 * DAY)
    expect((await h.db.select().from(friendsPreferences))[0]).toMatchObject({ revision: 2, ageMin: 18, ageMax: 30, radiusMiles: 10, goals: ['Study partner'], searchLocationId: id, setupStarted: true })
    const preferences = await h.request('GET', '/api/friends/preferences', { token: await signIn(member.email) })
    expect(preferences.body.preferences.searchArea).toEqual({ id, areaLabel: 'Stony Brook', usable: true })
  })

  it('carries a catalogue place still valid for the home city', async () => {
    const member = await legacy.oldMember()
    const placeId = crypto.randomUUID()
    await legacy.insert('location_private.places', { id: placeId, label: 'Stony Brook', region: 'NY', aliases: ['STONY BROOK', 'SBU'], latitude: 40.9126, longitude: -73.1234, provenance: 'reviewed', verified_until: daysFromNow(100), enabled: true })
    const id = await oldSearchArea(member.id, 'friends', { method: 'geocoded-area', source: 'home', placeId })
    await legacy.run()
    expect((await h.db.select().from(searchLocations))[0]).toMatchObject({ id, origin: 'place-search' })
  })

  it('leaves out an area the old rule no longer accepts, and the preferences lose it', async () => {
    const expired = await legacy.oldMember()
    await oldSearchArea(expired.id, 'friends', { expiresAt: daysFromNow(-1) })
    const deviceOff = await legacy.oldMember()
    await oldSearchArea(deviceOff.id, 'friends', { method: 'device-reported' })
    const unusable = await legacy.oldMember()
    await oldSearchArea(unusable.id, 'friends', { usable: false })
    const unreferenced = await legacy.oldMember()
    await legacy.insert('public.friends_search_location_refs', { id: crypto.randomUUID(), user_id: unreferenced.id, source: 'temporary', area_label: 'Setauket', latitude: 40.9, longitude: -73.1, usable: true })
    const report = await legacy.run()

    expect(await h.db.$count(searchLocations)).toBe(0)
    expect((await h.db.select().from(friendsPreferences)).map(row => row.searchLocationId)).toEqual([null, null, null])
    expect(Object.fromEntries(report.steps.find(step => step.to === 'search_locations')!.skipped)).toEqual({
      'no longer usable under the old rule': 3,
      'no preferences point at it': 1,
    })
  })

  it('carries a device-assisted area while the location setting is on', async () => {
    const member = await legacy.oldMember()
    await legacy.query('update public.account_settings set settings = $2 where user_id = $1', [member.id, { notifications: true, availability: true, discoverable: true, location: true }])
    const id = await oldSearchArea(member.id, 'friends', { method: 'device-reported' })
    await legacy.run()
    expect((await h.db.select().from(searchLocations))[0]).toMatchObject({ id, origin: 'device-assisted' })
  })

  it('turns the Dating documents into a Dating profile with the targets a save computes', async () => {
    const member = await legacy.oldMember()
    const id = await oldSearchArea(member.id, 'dating')
    const searchless = await legacy.oldMember()
    await legacy.insert('public.dating_owner_aggregates', {
      user_id: searchless.id, profile_revision: 1, search_revision: 1, search: 'null',
      profile: { gender: '', sexuality: '', intent: '', style: '', heightInches: null, visibility: { gender: false, sexuality: false, height: false }, clarifiedTargets: [], enabled: false },
    })
    await legacy.run()

    const [dating] = await h.db.select().from(datingProfiles).where(eq(datingProfiles.userId, member.id))
    expect(dating).toMatchObject({
      revision: 5, gender: 'Woman', sexuality: 'Straight', intent: 'Something casual', style: 'Monogamy', heightInches: 66,
      showGender: true, showSexuality: false, showHeight: true, clarifiedTargets: [], enabled: true,
      ...datingTargetColumns({ gender: 'Woman', sexuality: 'Straight', clarifiedTargets: [] }),
      ageMin: 20, ageMax: 28, radiusMiles: 15, searchLocationId: id,
    })
    expect(dating!.targetGenders).not.toEqual([])
    expect((await h.db.select().from(datingProfiles).where(eq(datingProfiles.userId, searchless.id)))[0]).toMatchObject({ ageMin: null, ageMax: null, radiusMiles: null, searchLocationId: null })
  })
})

describe('the legacy import: the schedule', () => {
  it('copies the schedule settings and merges free times that overlap', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('matching_private.scoring_settings', { user_id: member.id, revision: 2, time_zone: 'America/New_York', show_availability: true })
    for (const [start_time, end_time] of [['13:00', '14:00'], ['09:00', '11:00'], ['10:00', '12:00'], ['09:00', '10:00'], ['12:00', '12:30']]) {
      await legacy.insert('public.availability', { profile_id: member.id, dow: 1, start_time, end_time })
    }
    await legacy.run()

    expect((await h.db.select().from(scheduleSettings))[0]).toMatchObject({ revision: 2, timeZone: 'America/New_York', showAvailability: true })
    const windows = await h.db.select().from(availabilityWindows).orderBy(asc(availabilityWindows.id))
    // In the order of the oldest window each became.
    expect(windows.map(row => [row.startTime, row.endTime])).toEqual([['13:00:00', '14:00:00'], ['09:00:00', '12:00:00'], ['12:00:00', '12:30:00']])
  })
})

describe('the legacy import: connections and conversations', () => {
  it('carries the connection with its mode and the conversation with its messages, which the two can read', async () => {
    const [a, b] = [await legacy.oldMember({ id: PAIR[0] }), await legacy.oldMember({ id: PAIR[1] })]
    await legacy.insert('public.connections', { id: 7, user_a: a.id, user_b: b.id, status: 'accepted', initiated_by: a.id, created_at: new Date('2026-10-01T00:00:00Z'), responded_at: new Date('2026-10-02T00:00:00Z') })
    await legacy.insert('social_private.relationship_modes', { user_a: a.id, user_b: b.id, connection_id: 7, mode: 'friends' })
    const conversationId = crypto.randomUUID()
    await legacy.insert('public.conversations', { id: conversationId, kind: 'direct', source_key: `direct:${a.id}:${b.id}`, last_seq: 2 })
    await legacy.insert('public.conversation_participants', { conversation_id: conversationId, user_id: a.id, last_read_seq: 2 })
    await legacy.insert('public.conversation_participants', { conversation_id: conversationId, user_id: b.id, last_read_seq: 9 })
    await legacy.insert('public.messages', { conversation_id: conversationId, seq: 1, sender_id: a.id, body: 'Hi!', client_request_id: crypto.randomUUID(), created_at: new Date('2026-10-02T01:00:00Z') })
    await legacy.insert('public.messages', { conversation_id: conversationId, seq: 2, sender_id: b.id, body: 'Hello.', client_request_id: crypto.randomUUID(), created_at: new Date('2026-10-02T02:00:00Z') })
    await legacy.run()

    expect((await h.db.select().from(connections))[0]).toMatchObject({ userA: a.id, userB: b.id, status: 'accepted', initiatedBy: a.id, mode: 'friends', revokedAt: null })
    expect((await h.db.select().from(conversationParticipants).where(eq(conversationParticipants.userId, b.id)))[0]!.lastReadSeq).toBe(2)
    const token = await signIn(b.email)
    const inbox = await h.request('GET', '/api/conversations', { token })
    expect(inbox.body.items).toEqual([expect.objectContaining({ id: conversationId, person: expect.objectContaining({ id: a.id }) })])
    const history = await h.request('GET', `/api/conversations/${conversationId}/messages`, { token })
    expect(history.body.items.map((message: { seq: number, body: string }) => [message.seq, message.body])).toEqual([[2, 'Hello.'], [1, 'Hi!']])
  })

  it('revokes a connection a block ended, even after an unblock, from the block or from the import', async () => {
    const [a, b, c] = [await legacy.oldMember(), await legacy.oldMember(), await legacy.oldMember()]
    const pair = (x: string, y: string) => (x < y ? [x, y] : [y, x])
    const [ab1, ab2] = pair(a.id, b.id)
    const [ac1, ac2] = pair(a.id, c.id)
    await legacy.insert('public.connections', { id: 1, user_a: ab1, user_b: ab2, status: 'accepted', initiated_by: a.id })
    await legacy.insert('public.blocks', { blocker_id: b.id, blocked_id: a.id, created_at: new Date('2026-11-01T00:00:00Z') })
    await legacy.insert('public.connections', { id: 2, user_a: ac1, user_b: ac2, status: 'pending', initiated_by: a.id })
    await legacy.insert('safety_private.revoked_connections', { connection_id: 2 })
    const before = Date.now()
    await legacy.run()

    // New ids follow the old ones.
    const [blocked, revoked] = await h.db.select().from(connections).orderBy(asc(connections.id))
    expect(blocked!.revokedAt!.toISOString()).toBe('2026-11-01T00:00:00.000Z')
    expect(revoked!.revokedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000)
  })

  it('opens a conversation for an accepted connection without one, and leaves group chats and stale requests out', async () => {
    const [a, b] = [await legacy.oldMember({ id: PAIR[0] }), await legacy.oldMember({ id: PAIR[1] })]
    await legacy.insert('public.connections', { id: 3, user_a: a.id, user_b: b.id, status: 'accepted', initiated_by: b.id })
    await legacy.insert('public.connections', { id: 4, user_a: a.id, user_b: null, status: 'pending', initiated_by: a.id })
    await legacy.insert('social_private.relationship_modes', { user_a: a.id, user_b: b.id, connection_id: null, mode: 'dating' })
    await legacy.insert('public.conversations', { id: crypto.randomUUID(), kind: 'event_group', source_key: 'event_group:1', last_seq: 0 })
    await legacy.insert('public.connection_request_log', { initiated_by: b.id, created_at: new Date(Date.now() - 60 * 60 * 1000) })
    await legacy.insert('public.connection_request_log', { initiated_by: b.id, created_at: daysFromNow(-2) })
    const report = await legacy.run()

    expect((await h.db.select().from(connections)).map(row => [row.userA, row.mode])).toEqual([[a.id, null]])
    const [opened] = await h.db.select().from(conversations)
    expect(opened).toMatchObject({ userA: a.id, userB: b.id, lastSeq: 0 })
    expect(await h.db.$count(conversationParticipants)).toBe(2)
    expect(await h.db.$count(sentConnectionRequests)).toBe(1)
    const inbox = await h.request('GET', '/api/conversations', { token: await signIn(a.email) })
    expect(inbox.body.items.map((item: { id: string }) => item.id)).toEqual([opened!.id])
    expect(Object.fromEntries(report.steps.find(step => step.to === 'connections.mode')!.skipped)).toEqual({ 'describes a connection that no longer exists': 1 })
  })

  it('gives the later of two messages that share a request id a new one', async () => {
    const [a, b, c] = [await legacy.oldMember(), await legacy.oldMember(), await legacy.oldMember()]
    const requestId = crypto.randomUUID()
    for (const [other, at] of [[b, '2026-10-02T00:00:00Z'], [c, '2026-10-01T00:00:00Z']] as const) {
      const [x, y] = [a.id, other.id].sort() as [string, string]
      const id = crypto.randomUUID()
      await legacy.insert('public.conversations', { id, kind: 'direct', source_key: `direct:${x}:${y}`, last_seq: 1 })
      await legacy.insert('public.conversation_participants', { conversation_id: id, user_id: x })
      await legacy.insert('public.conversation_participants', { conversation_id: id, user_id: y })
      await legacy.insert('public.messages', { conversation_id: id, seq: 1, sender_id: a.id, body: 'Same retry id', client_request_id: requestId, created_at: new Date(at) })
    }
    await legacy.run()

    const rows = await h.db.select().from(messages).orderBy(asc(messages.createdAt))
    expect(rows[0]!.clientRequestId).toBe(requestId)
    expect(rows[1]!.clientRequestId).not.toBe(requestId)
  })
})

describe('the legacy import: events and push', () => {
  it('carries the SB Engaged events with their photo lookups, cooldown and runs, and nothing of other sources', async () => {
    const listing = (row: Record<string, unknown>) => legacy.insert('public.listings', {
      id: crypto.randomUUID(), title: 'Tote Bags', source: 'sbengaged', external_id: crypto.randomUUID(), starts_at: daysFromNow(3), ...row,
    })
    const eventId = crypto.randomUUID()
    await listing({ id: eventId, latitude: 40.91, longitude: -73.12, category: 'Arts' })
    const ticketed = crypto.randomUUID()
    await listing({ id: ticketed, source: 'ticketmaster' })
    await listing({ listing_type: 'restaurant' })
    await legacy.insert('ingestion_private.sbengaged_control', { mode: 'producer', cooldown_until: daysFromNow(1) })
    await legacy.insert('ingestion_private.sbengaged_photos', { listing_id: eventId, outcome: 'photo', attempts: 1 })
    await legacy.insert('ingestion_private.sbengaged_photos', { listing_id: ticketed })
    await legacy.insert('public.ingestion_runs', { source: 'sbengaged', mode: 'full', status: 'completed' })
    await legacy.insert('public.ingestion_runs', { source: 'ticketmaster', mode: 'full', status: 'completed' })
    await legacy.run()

    expect((await h.db.select().from(events)).map(row => [row.id, row.location])).toEqual([[eventId, { latitude: 40.91, longitude: -73.12 }]])
    expect((await h.db.select().from(eventSources))[0]!.cooldownUntil!.getTime()).toBeGreaterThan(Date.now())
    expect((await h.db.select().from(eventPhotoLookups)).map(row => [row.eventId, row.outcome])).toEqual([[eventId, 'photo']])
    expect(await h.db.$count(ingestionRuns)).toBe(1)
    const event = await h.request('GET', `/api/events/${eventId}`)
    expect(event.status).toBe(200)
    expect(event.body).toMatchObject({ id: eventId, title: 'Tote Bags', category: 'Arts' })
  })

  it('clears a cooldown that has passed', async () => {
    await legacy.insert('ingestion_private.sbengaged_control', { mode: 'producer' })
    await legacy.run()
    expect((await h.db.select().from(eventSources))[0]).toMatchObject({ source: 'sbengaged', cooldownUntil: null })
  })

  it('copies push devices', async () => {
    const member = await legacy.oldMember()
    await legacy.insert('public.push_devices', { token: 'f'.repeat(40), user_id: member.id, platform: 'android' })
    await legacy.run()
    expect(await h.db.select({ token: pushDevices.token, userId: pushDevices.userId }).from(pushDevices)).toEqual([{ token: 'f'.repeat(40), userId: member.id }])
  })
})
