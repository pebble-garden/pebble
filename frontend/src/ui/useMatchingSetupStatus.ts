import { useCallback } from 'react'
import { datingClient } from '../features/matchmaking/dating-client'
import { friendsClient } from '../features/matchmaking/friends-client'
import { useLoad } from './hooks'

/** Where setup for a mode stands: whether the profile and the search area are in place. */
export function useMatchingSetupStatus(mode: 'friends' | 'dating') {
  return useLoad(useCallback(async (signal: AbortSignal): Promise<{ profileReady: boolean, areaReady: boolean }> =>
    mode === 'friends' ? friendsClient.status(signal) : datingClient.status(signal), [mode]))
}
