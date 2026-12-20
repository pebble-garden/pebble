import { afterEach, expect, it, vi } from 'vitest'
import type { EventPicks } from '../../../shared/event-picks'
import type { LiveEvent } from '../../../shared/events'
import type { Message } from '../../../shared/messaging'
import { eventDate } from '../../src/features/events/client'
import { eventLinkId, eventMessageBody, eventMessageText, eventPicksRequest, pickReasonText } from '../../src/features/events/picks'
import { eventPicksView } from '../../src/features/events/event-picks-state'
import { eventCanBeSuggested, sharedEvents } from '../../src/features/events/useEventPicks'

afterEach(() => vi.unstubAllGlobals())

const CONVERSATION = 'c0000000-0000-4000-8000-000000000001'
const ME = 'a0000000-0000-4000-8000-00000000000a'
const PEER = 'b0000000-0000-4000-8000-00000000000b'
const inHours = (hours: number) => new Date(Date.now() + hours * 3600e3).toISOString()
const event: LiveEvent = {
  id: 'e0000000-0000-4000-8000-000000000001', title: 'Jazz night', description: 'Bring a friend.', category: 'Concert', startsAt: inHours(48), endsAt: null,
  locationName: 'Staller Center', address: '100 Nicolls Rd', city: 'Stony Brook', imageUrl: null, source: 'sbengaged', sourceUrl: null, status: 'active', distanceMiles: null,
}
let seq = 0
const message = (senderId: string, body: string, createdAt = inHours(-1)): Message => ({ id: crypto.randomUUID(), conversationId: CONVERSATION, seq: ++seq, senderId, body, createdAt })

it('reads the picks of a chat from the API', async () => {
  const picks: EventPicks = { algorithmVersion: 'event-picks-v1', picks: [{ event, reason: { kind: 'shared', viewerInterest: 'Music', peerInterest: 'music' } }] }
  const fetch = vi.fn(async () => Response.json(picks))
  vi.stubGlobal('fetch', fetch)
  await expect(eventPicksRequest(CONVERSATION)).resolves.toEqual(picks)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/event-picks/${CONVERSATION}`, expect.objectContaining({ method: 'GET' }))
})

it('refuses picks that are not in the contract', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ picks: [{ event: { ...event, starts_at: event.startsAt }, reason: { kind: 'nearby' } }] })))
  await expect(eventPicksRequest(CONVERSATION)).rejects.toMatchObject({ code: 'invalid_response' })
})

it('writes a shared event as a readable message that ends in the event\'s path', () => {
  const body = eventMessageBody(event)
  expect(body.split('\n')).toEqual(['Jazz night', `${eventDate(event.startsAt, null)} · Staller Center`, `/events/${event.id}`])
  expect(eventLinkId(body)).toBe(event.id)
  expect(eventMessageText(body)).toBe(`Jazz night\n${eventDate(event.startsAt, null)} · Staller Center`)
})

it('writes an event without a time or a place as its title and path', () => {
  expect(eventMessageBody({ ...event, startsAt: null, locationName: null })).toBe(`Jazz night\n/events/${event.id}`)
  expect(eventMessageBody({ ...event, title: 'x'.repeat(250), startsAt: null, locationName: null }).split('\n')[0]).toBe(`${'x'.repeat(199)}…`)
})

it('reads an ordinary message as no event', () => {
  expect(eventLinkId('See you at /events/tonight')).toBeNull()
  expect(eventMessageText('See you there')).toBe('See you there')
})

it.each([
  [{ kind: 'shared', viewerInterest: 'Music', peerInterest: 'music' }, 'You both like music'],
  [{ kind: 'both', viewerInterest: 'Chess', peerInterest: 'Food' }, 'You like Chess · Sam likes food'],
  [{ kind: 'viewer', viewerInterest: 'Chess', peerInterest: null }, 'You like Chess'],
  [{ kind: 'peer', viewerInterest: null, peerInterest: 'Food' }, 'Sam likes food'],
  [{ kind: 'viewer', viewerInterest: null, peerInterest: null }, 'Near you both'],
] as const)('words the reason %j', (reason, text) => {
  expect(pickReasonText(reason, 'Sam')).toBe(text)
})

it('suggests only an event that is active and still to come', () => {
  expect(eventCanBeSuggested(event)).toBe(true)
  expect(eventCanBeSuggested({ ...event, startsAt: inHours(-1) })).toBe(false)
  expect(eventCanBeSuggested({ ...event, startsAt: null })).toBe(false)
  expect(eventCanBeSuggested({ ...event, status: 'rescheduled' })).toBe(false)
  expect(eventCanBeSuggested({ ...event, status: 'cancelled' })).toBe(false)
})

it('knows which events the chat already holds, and who shared each first', () => {
  const other = 'e0000000-0000-4000-8000-000000000002'
  const shared = sharedEvents([
    message(PEER, eventMessageBody(event)),
    message(ME, eventMessageBody(event)),
    message(ME, `Pottery\n/events/${other}`),
    message(PEER, 'Sounds good'),
  ], ME)
  expect([...shared]).toEqual([[event.id, 'peer'], [other, 'me']])
})

it('shows the picks open at first, as a chip once both are talking, and not at all in a long or old chat', () => {
  const now = Date.now()
  const view = (messages: Message[], changes: Partial<Parameters<typeof eventPicksView>[0]> = {}) =>
    eventPicksView({ remaining: 2, messages, me: ME, sentPick: false, dismissed: false, peek: false, now, ...changes })
  const talking = [message(ME, 'Hi'), message(PEER, 'Hey'), message(ME, 'Coffee?'), message(PEER, 'Yes')]
  expect(view([])).toBe('open')
  expect(view([message(ME, 'Hi'), message(PEER, 'Hey')])).toBe('open')
  expect(view(talking)).toBe('chip')
  expect(view([], { sentPick: true })).toBe('chip')
  expect(view(talking, { peek: true })).toBe('open')
  expect(view([], { dismissed: true })).toBe('hidden')
  expect(view([], { remaining: 0, peek: true })).toBe('hidden')
  expect(view(Array.from({ length: 20 }, () => message(ME, 'Hi')))).toBe('hidden')
  expect(view([message(PEER, 'Hi', inHours(-73))])).toBe('hidden')
})
