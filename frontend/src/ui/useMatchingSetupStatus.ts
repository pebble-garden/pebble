import { useCallback } from 'react'
import { useCurrent } from './current'
import { useLoad } from './hooks'
import { matchingClient } from './matching-client'

export function useMatchingSetupStatus() {
  const token = useCurrent().session.access_token
  return useLoad(useCallback(signal => matchingClient(token).matchingSetup(signal), [token]))
}
