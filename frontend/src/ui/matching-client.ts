import { z } from 'zod'
import { apiUrl } from '../platform/native'
import { FriendsBatchRequestSchema, FriendsBatchResponseSchema, FriendsDiscoveryStatusSchema, MatchingSetupStatusSchema } from '../../../shared/friends-discovery'
import { DatingBatchRequestSchema, DatingBatchResponseSchema } from '../../../shared/dating-live'
import { MatchingScoringSettingsResponseSchema, SaveMatchingScoringSettingsSchema, type SaveMatchingScoringSettings } from '../../../shared/matching-scoring'
import { ConnectionStateSchema } from '../../../shared/connections'
const peopleLoadError = 'Couldn’t load people. Check your connection and try again.'
export class MatchingError extends Error { constructor(readonly status: number, message: string, readonly code?: string) { super(message) } }
export function matchingClient(token: string) {
  async function request<T>(path: string, schema: z.ZodType<T>, options: { body?: unknown; method?: string; signal?: AbortSignal; read?: string } = {}): Promise<T> {
    const controller = new AbortController(), abort = () => controller.abort()
    options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort()
    const timer = setTimeout(abort, 15000)
    try {
      const response = await fetch(apiUrl(`/api/matchmaking${path}`), { method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
        headers: { Authorization: `Bearer ${token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: controller.signal, cache: 'no-store' })
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const error = z.object({ error: z.string().max(250), code: z.string().max(50).optional() }).safeParse(data)
        throw new MatchingError(response.status, error.success ? error.data.error : 'Matching could not be confirmed. Refresh before trying again.', error.success ? error.data.code : undefined)
      }
      const parsed = schema.safeParse(data)
      if (!parsed.success) throw new MatchingError(502, 'The response could not be confirmed. Refresh before trying again.')
      return parsed.data
    } catch (error) {
      if (error instanceof MatchingError) throw error
      // Reads cannot have saved anything; only writes keep the "may already be saved" warning.
      const read = options.read ?? (options.body === undefined && (options.method ?? 'GET') === 'GET' ? 'Couldn’t load. Check your connection and try again.' : undefined)
      throw new MatchingError(0, read ?? 'Connection interrupted. Refresh before trying again; changes may already be saved.')
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
  }
  return {
    matchingSetup: (signal?: AbortSignal) => request('/friends/setup', MatchingSetupStatusSchema, { signal }),
    startFriends: () => request('/friends/start', FriendsDiscoveryStatusSchema, { body: {} }),
    friendsStatus: (signal?: AbortSignal) => request('/friends/status', FriendsDiscoveryStatusSchema, { signal }),
    friends: (excludedIds: string[], signal?: AbortSignal) => request('/friends/recommendations', FriendsBatchResponseSchema, { body: FriendsBatchRequestSchema.parse({ excludedIds, limit: 10 }), signal, read: peopleLoadError }),
    dating: (excludedIds: string[], signal?: AbortSignal) => request('/dating/recommendations', DatingBatchResponseSchema, { body: DatingBatchRequestSchema.parse({ excludedIds, limit: 10 }), signal, read: peopleLoadError }),
    connect: (mode: 'Friends' | 'Dating', target: string) => request(mode === 'Friends' ? `/friends/requests/${encodeURIComponent(target)}` : `/dating/requests/${encodeURIComponent(target)}`, ConnectionStateSchema, { body: {} }),
    acceptFriend: (target: string) => request(`/friends/requests/${encodeURIComponent(target)}/accept`, ConnectionStateSchema, { body: {} }),
    schedule: (signal?: AbortSignal) => request('/schedule', MatchingScoringSettingsResponseSchema, { signal }),
    saveSchedule: (value: SaveMatchingScoringSettings, signal?: AbortSignal) => request('/schedule', MatchingScoringSettingsResponseSchema, { body: SaveMatchingScoringSettingsSchema.parse(value), method: 'PUT', signal }),
  }
}
