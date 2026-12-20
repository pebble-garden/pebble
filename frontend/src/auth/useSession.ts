import { useSyncExternalStore } from 'react'
import { refreshSession } from './auth-client'
import { onSessionChangedElsewhere, sessionState, subscribeSession } from './session-store'

let watchers = 0
let stopWatching = () => {}

// Asks the API about the session now, and again whenever the answer may have changed: the app
// returns to the foreground, the network returns, or another tab signs in or out.
function watch() {
  const check = () => { void refreshSession().catch(() => undefined) }
  const shown = () => { if (document.visibilityState === 'visible') check() }
  document.addEventListener('visibilitychange', shown)
  window.addEventListener('online', check)
  const unheard = onSessionChangedElsewhere(() => { void refreshSession(false).catch(() => undefined) })
  check()
  return () => {
    document.removeEventListener('visibilitychange', shown)
    window.removeEventListener('online', check)
    unheard()
  }
}

function subscribe(listener: () => void) {
  const unsubscribe = subscribeSession(listener)
  if (watchers++ === 0) stopWatching = watch()
  return () => {
    unsubscribe()
    if (--watchers === 0) stopWatching()
  }
}

/**
 * Who is signed in. `ready` is false until the API has answered once; until then `session` is
 * `null` and says nothing. Every component that calls this reads the same state.
 */
export function useSession() {
  return useSyncExternalStore(subscribe, sessionState)
}
