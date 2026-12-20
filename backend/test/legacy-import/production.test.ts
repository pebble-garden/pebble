import { asc, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { sentConnectionRequests } from '../../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../../src/conversations/schema.js'
import { convertBigintMessages } from '../../tools/legacy-import/bigint-messages.js'
import { createHarness } from '../harness.js'
import { OLD_PASSWORD, createLegacy } from './legacy.js'

// The tables production holds differently from the migration chain (docs/DATA-MIGRATION.md,
// "What production holds instead").

const h = createHarness()
const legacy = createLegacy({ variant: 'production' })

const PAIR = ['10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'] as const
const OTHER = '30000000-0000-4000-8000-000000000003'

async function signIn(email: string) {
  const signedIn = await h.request('POST', '/api/auth/sign-in/email', { body: { email: email.toLowerCase(), password: OLD_PASSWORD } })
  expect(signedIn.status).toBe(200)
  return signedIn.headers.get('set-auth-token')!
}

describe('the legacy import: production', () => {
  it('carries bigint conversations under their uuids, numbering messages 1, 2, 3 and keeping request ids and read states', async () => {
    const [a, b, c] = [await legacy.oldMember({ id: PAIR[0] }), await legacy.oldMember({ id: PAIR[1] }), await legacy.oldMember({ id: OTHER })]
    await legacy.insert('public.connections', { id: 7, user_a: a.id, user_b: b.id, status: 'accepted', initiated_by: a.id, created_at: new Date('2026-11-15T00:00:00Z'), responded_at: new Date('2026-11-16T00:00:00Z') })
    const [ab, ac] = [crypto.randomUUID(), crypto.randomUUID()]
    await legacy.insert('public.conversations', { id: 12, user_a: a.id, user_b: b.id, created_at: new Date('2026-11-16T03:30:00Z') })
    await legacy.insert('public.conversations', { id: 20, user_a: a.id, user_b: c.id })
    await legacy.insert('social_private.conversations', { legacy_id: 12, id: ab })
    await legacy.insert('social_private.conversations', { legacy_id: 20, id: ac })
    // Bigint ids run across conversations with gaps; b has read up to message 30, a marked b's 31 read.
    const sent = [
      { id: 19, conversation_id: 12, sender_id: a.id, body: 'Hi!', read_at: new Date('2026-11-16T04:00:00Z') },
      { id: 25, conversation_id: 20, sender_id: a.id, body: 'Other chat' },
      { id: 30, conversation_id: 12, sender_id: b.id, body: 'Hello.' },
      { id: 31, conversation_id: 12, sender_id: b.id, body: 'How are you?', read_at: new Date('2026-11-16T05:00:00Z') },
      { id: 40, conversation_id: 12, sender_id: a.id, body: 'Good!' },
    ]
    const uuids = new Map<number, string>()
    for (const [index, message] of sent.entries()) {
      await legacy.insert('public.messages', { ...message, created_at: new Date(Date.UTC(2026, 10, 16, 3, 31 + index)) })
      uuids.set(message.id, crypto.randomUUID())
      await legacy.insert('social_private.messages', { legacy_id: message.id, id: uuids.get(message.id) })
    }
    const requestId = crypto.randomUUID()
    await legacy.insert('social_private.send_requests', { actor_id: a.id, request_id: requestId, message_id: 19 })
    await legacy.insert('social_private.read_states', { conversation_id: 12, actor_id: b.id, seq: 30 })
    const report = await legacy.run()

    expect(await h.db.select({ id: conversations.id, lastSeq: conversations.lastSeq }).from(conversations).orderBy(asc(conversations.lastSeq)))
      .toEqual([{ id: ac, lastSeq: 1 }, { id: ab, lastSeq: 4 }])
    const rows = await h.db.select().from(messages).where(eq(messages.conversationId, ab)).orderBy(asc(messages.seq))
    expect(rows.map(row => [row.seq, row.id, row.body])).toEqual([
      [1, uuids.get(19), 'Hi!'], [2, uuids.get(30), 'Hello.'], [3, uuids.get(31), 'How are you?'], [4, uuids.get(40), 'Good!'],
    ])
    expect(rows[0]!.clientRequestId).toBe(requestId)
    expect(new Set(rows.map(row => row.clientRequestId)).size).toBe(4)
    const seats = await h.db.select().from(conversationParticipants).where(eq(conversationParticipants.conversationId, ab))
    // a: b's 31 was marked read (seq 3). b: everything up to bigint 30 (seq 2), and a's 19 was marked read.
    expect(Object.fromEntries(seats.map(seat => [seat.userId, seat.lastReadSeq]))).toEqual({ [a.id]: 3, [b.id]: 2 })
    expect(report.decisions).toEqual([])

    const token = await signIn(b.email)
    const inbox = await h.request('GET', '/api/conversations', { token })
    expect(inbox.body.items).toEqual([expect.objectContaining({ id: ab, person: expect.objectContaining({ id: a.id }) })])
    const history = await h.request('GET', `/api/conversations/${ab}/messages`, { token })
    expect(history.body.items.map((message: { seq: number }) => message.seq)).toEqual([4, 3, 2, 1])
  })

  it('derives the same ids on every run for rows that had no uuid or request id, and skips a message of no conversation', () => {
    const at = new Date('2026-11-16T03:30:00Z')
    const convert = () => convertBigintMessages(
      [{ id: 1, uuid: null, user_a: PAIR[0], user_b: PAIR[1], created_at: at }],
      [
        { id: 7, uuid: null, conversation_id: 1, sender_id: PAIR[0], body: 'No uuid', read_at: null, created_at: at, request_id: null },
        { id: 8, uuid: null, conversation_id: null, sender_id: PAIR[0], body: 'Lost', read_at: null, created_at: at, request_id: null },
      ],
      [],
    )
    const [first, second] = [convert(), convert()]
    expect(second).toEqual(first)
    const message = first.messages.find(row => row.body === 'No uuid')!
    expect(message).toMatchObject({ conversation_id: first.conversations[0]!.id, seq: 1 })
    expect(message.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(message.client_request_id).not.toBe(message.id)
    expect(first.messages.find(row => row.body === 'Lost')!.conversation_id).toBe('')
    expect(first.participants.map(row => row.last_read_seq)).toEqual([0, 0])
  })

  it('counts the request allowance from connections where the old trigger never wrote the log', async () => {
    const [a, b] = [await legacy.oldMember({ id: PAIR[0] }), await legacy.oldMember({ id: PAIR[1] })]
    await legacy.insert('public.connections', { id: 1, user_a: a.id, user_b: b.id, status: 'pending', initiated_by: a.id, created_at: new Date(Date.now() - 60 * 60 * 1000) })
    // Stale: nothing reads it.
    await legacy.insert('public.connection_request_log', { initiated_by: b.id, created_at: new Date(Date.now() - 60 * 60 * 1000) })
    const report = await legacy.run()

    expect(await h.db.select({ userId: sentConnectionRequests.userId }).from(sentConnectionRequests)).toEqual([{ userId: a.id }])
    expect(report.steps.find(step => step.to === 'sent_connection_requests')!.from).toBe('public.connections (the log is stale)')
  })
})
