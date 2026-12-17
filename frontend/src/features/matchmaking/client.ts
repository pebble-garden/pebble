import { type z } from 'zod'
import { AccountSchema, SaveAccountSchema, accountOnboardingHeader, type SaveAccount } from '../../../../shared/account'
import { MatchingErrorSchema } from '../../../../shared/matchmaking'
import { apiUrl } from '../../platform/native'

export class MatchmakingClientError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message) }
}
export function matchmakingClient(token: string) {
  async function request<T>(path: string, schema: z.ZodType<T>, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) controller.abort()
    // Keep the deadline alive through JSON/body consumption, not just headers.
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(path === 'account' && { [accountOnboardingHeader]: 'progressive' }),
      }
      const response = await fetch(apiUrl(`/api/matchmaking/${path}`), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', signal: controller.signal })
      let data: unknown
      try { data = await response.json() } catch { throw new MatchmakingClientError('malformed', response.status, 'Matching service returned an invalid response.') }
      if (!response.ok) {
        const error = MatchingErrorSchema.safeParse(data)
        throw new MatchmakingClientError(error.success ? error.data.code : 'provider', response.status, error.success ? error.data.error : 'Matching service is unavailable. Please try again.')
      }
      const parsed = schema.safeParse(data)
      if (!parsed.success) throw new MatchmakingClientError('malformed', 502, 'Matching service returned an invalid response.')
      return parsed.data
    } catch (failure) {
      // Aborting local transport does not prove a write was rolled back.
      if (controller.signal.aborted) throw new MatchmakingClientError('provider', 503, 'Matching request timed out. Its outcome may be uncertain; refresh to confirm.')
      // fetch rejects with a bare TypeError when offline; the write may still have landed.
      if (failure instanceof TypeError) throw new MatchmakingClientError('network', 503, 'Couldn’t reach the matching service. It may not have gone through; check your connection and try again.')
      throw failure
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
  }
  return {
    account: () => request('account', AccountSchema),
    saveAccount: (account: SaveAccount) => request('account', AccountSchema, 'PUT', SaveAccountSchema.parse(account)),
  }
}
