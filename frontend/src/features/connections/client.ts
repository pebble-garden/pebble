import { z, type ZodType } from 'zod'
import { MAX_PAGE_SIZE, type Page } from '../../../../shared/api'
import { ConnectionPageSchema, ConnectionRequestPageSchema, ConnectionStateSchema, RequestAllowanceSchema } from '../../../../shared/connections'
import { authorizedRequest } from '../../auth/authorizedRequest'

/** A list from its first page to its last, in the API's order. */
async function everyPage<Item>(path: string, schema: ZodType<Page<Item>>, signal?: AbortSignal) {
  const items: Item[] = []
  let cursor: string | null = null
  do {
    const page: Page<Item> = await authorizedRequest(`${path}?limit=${MAX_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, schema, { signal })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

const withPerson = (userId: string) => `/api/connections/${encodeURIComponent(userId)}`
const incomingFrom = (userId: string) => `/api/connections/requests/incoming/${encodeURIComponent(userId)}`

export const connections = {
  allowance: (signal?: AbortSignal) => authorizedRequest('/api/connections/requests/allowance', RequestAllowanceSchema, { signal }),
  /** Where the user and one other person stand. */
  state: (userId: string, signal?: AbortSignal) => authorizedRequest(withPerson(userId), ConnectionStateSchema, { signal }),
  /** Everyone the user is connected to, most recently connected first. */
  connected: (signal?: AbortSignal) => everyPage('/api/connections', ConnectionPageSchema, signal),
  /** The requests that wait for the user's answer, newest first. */
  incoming: (signal?: AbortSignal) => everyPage('/api/connections/requests/incoming', ConnectionRequestPageSchema, signal),
  /** The requests the user sent that wait for an answer, newest first. */
  sent: (signal?: AbortSignal) => everyPage('/api/connections/requests/sent', ConnectionRequestPageSchema, signal),
  /** Connects the two and answers with their conversation. */
  accept: (userId: string) => authorizedRequest(`${incomingFrom(userId)}/accept`, ConnectionStateSchema, { method: 'POST' }),
  // The three below also succeed when there is nothing left to remove.
  decline: (userId: string) => authorizedRequest(incomingFrom(userId), z.null(), { method: 'DELETE' }),
  cancel: (userId: string) => authorizedRequest(`/api/connections/requests/sent/${encodeURIComponent(userId)}`, z.null(), { method: 'DELETE' }),
  disconnect: (userId: string) => authorizedRequest(withPerson(userId), z.null(), { method: 'DELETE' }),
}
