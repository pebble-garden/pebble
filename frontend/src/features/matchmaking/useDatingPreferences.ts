import type { DatingPreferences, SaveDatingPreferences } from '../../../../shared/dating'
import { datingClient } from './dating-client'
import { usePreferencesResource, type PreferencesResource } from './usePreferencesResource'

const datingPreferences: PreferencesResource<DatingPreferences, SaveDatingPreferences> = {
  read: signal => datingClient.preferences(signal),
  save: (value, owner, signal) => datingClient.savePreferences(value, owner, signal),
  messages: {
    signedOut: 'Sign in to load saved Dating preferences.',
    unavailable: 'Dating preferences are unavailable. Reload saved preferences before saving.',
    conflict: 'Dating preferences changed. Reload them to replace this draft before saving.',
    uncertain: 'Dating save could not be confirmed. Changes may already be saved. Reload Dating preferences before saving again.',
  },
}

/** The signed-in user's Dating details and search. They are edited only while Dating is paused. */
export function useDatingPreferences(owner: string | null, accountBusy = false) {
  const resource = usePreferencesResource(owner, accountBusy, datingPreferences)
  const enabled = !!resource.snapshot?.enabled
  return {
    ...resource,
    canWrite: resource.canWrite && !enabled,
    save: (value: SaveDatingPreferences) => enabled ? Promise.resolve(null) : resource.save(value),
  }
}
