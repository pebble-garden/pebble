import type pg from 'pg'
import { stableId } from './ids.js'
import type { OldConversation, OldMessage, OldParticipant, OldRequestLog } from './source.js'

// Production was installed from the legacy bundle, not only from the migration chain, and keeps
// conversations and messages in the bigint tables `public.conversations` and `public.messages`,
// with their client-facing uuids in `social_private`. This reads them into the shape of the
// uuid tables the migration chain builds, so the mapping has one input. docs/DATA-MIGRATION.md,
// "What production holds instead", gives each rule.

interface BigintConversation { id: number, uuid: string | null, user_a: string | null, user_b: string | null, created_at: Date }
interface BigintMessage { id: number, uuid: string | null, conversation_id: number | null, sender_id: string | null, body: string, read_at: Date | null, created_at: Date, request_id: string | null }
interface ReadState { conversation_id: number, actor_id: string, seq: number }

/** True when the old database keeps messages in the legacy bigint tables. */
export async function hasBigintMessages(client: pg.Client) {
  const { rows } = await client.query<{ legacy: boolean }>("select to_regclass('social_private.messages') is not null as legacy")
  return rows[0]!.legacy
}

export async function readBigintMessages(client: pg.Client) {
  const all = async <Row extends object>(text: string) => (await client.query<Row>(text)).rows
  // A null timestamp is allowed by these tables but production holds none; the snapshot's own
  // time stands in so that the row is still carried.
  const conversations = await all<BigintConversation>(`
    select c.id, s.id as uuid, c.user_a, c.user_b, coalesce(c.created_at, now()) as created_at
    from public.conversations c left join social_private.conversations s on s.legacy_id = c.id
    order by c.id`)
  const messages = await all<BigintMessage>(`
    select m.id, s.id as uuid, m.conversation_id, m.sender_id, m.body, m.read_at,
      coalesce(m.created_at, now()) as created_at,
      (select min(r.request_id::text)::uuid from social_private.send_requests r where r.message_id = m.id) as request_id
    from public.messages m left join social_private.messages s on s.legacy_id = m.id
    order by m.conversation_id, m.id`)
  const readStates = await all<ReadState>('select conversation_id, actor_id, seq from social_private.read_states')
  return convertBigintMessages(conversations, messages, readStates)
}

export function convertBigintMessages(oldConversations: BigintConversation[], oldMessages: BigintMessage[], readStates: ReadState[]) {
  const conversationIds = new Map(oldConversations.map(row => [row.id, row.uuid ?? stableId('legacy-conversation', String(row.id))]))
  const readUpTo = new Map(readStates.map(row => [`${row.conversation_id}\n${row.actor_id}`, row.seq]))

  // `seq` is the message's place in its conversation in ascending bigint id: 1, 2, 3, ...
  const byConversation = new Map<number | null, BigintMessage[]>()
  for (const message of oldMessages) {
    const list = byConversation.get(message.conversation_id) ?? []
    list.push(message)
    byConversation.set(message.conversation_id, list)
  }
  for (const list of byConversation.values()) list.sort((a, b) => a.id - b.id)

  const messages: OldMessage[] = []
  for (const [conversationId, list] of byConversation) {
    list.forEach((message, index) => {
      const id = message.uuid ?? stableId('legacy-message', String(message.id))
      messages.push({
        id,
        // A message of no known conversation keeps an id that matches none, so the mapping
        // reports it as not carried over.
        conversation_id: conversationId === null ? '' : conversationIds.get(conversationId) ?? `legacy:${conversationId}`,
        seq: index + 1,
        sender_id: message.sender_id,
        body: message.body,
        created_at: message.created_at,
        client_request_id: message.request_id ?? stableId('legacy-message-request', id),
      })
    })
  }

  const conversations: OldConversation[] = []
  const participants: OldParticipant[] = []
  for (const conversation of oldConversations) {
    const id = conversationIds.get(conversation.id)!
    const list = byConversation.get(conversation.id) ?? []
    conversations.push({ id, kind: 'direct', source_key: `direct:${conversation.user_a}:${conversation.user_b}`, last_seq: list.length, created_at: conversation.created_at })
    for (const userId of [conversation.user_a, conversation.user_b]) {
      if (userId === null) continue
      // The newest message the user has read: one up to their read state, or one from the other
      // person that was marked read.
      const upTo = readUpTo.get(`${conversation.id}\n${userId}`) ?? 0
      let lastRead = 0
      list.forEach((message, index) => {
        if (message.id <= upTo || (message.sender_id !== userId && message.read_at !== null)) lastRead = index + 1
      })
      participants.push({ conversation_id: id, user_id: userId, last_read_seq: lastRead })
    }
  }
  return { conversations, participants, messages }
}

/**
 * True when the live `connections_before_insert` counts `public.connections` for the request
 * allowance instead of writing `connection_request_log`, which is then stale.
 */
export async function countsRequestsFromConnections(client: pg.Client) {
  const { rows } = await client.query<{ source: string | null }>("select prosrc as source from pg_proc where oid = to_regprocedure('public.connections_before_insert()')")
  const source = rows[0]?.source
  return source != null && !source.includes('connection_request_log')
}

/** The allowance where the log is stale: every connection created in the last 24 hours. */
export async function readRequestsFromConnections(client: pg.Client): Promise<OldRequestLog[]> {
  const { rows } = await client.query<OldRequestLog>(`
    select initiated_by, created_at from public.connections
    where created_at > now() - interval '24 hours' order by created_at, initiated_by`)
  return rows
}
