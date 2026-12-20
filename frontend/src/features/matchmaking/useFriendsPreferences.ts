import type { FriendsSearchPreferences, SaveFriendsSearchPreferences } from '../../../../shared/friends-search-preferences'
import { friendsClient } from './friends-client'
import { usePreferencesResource, type PreferencesResource } from './usePreferencesResource'

const friendsPreferences: PreferencesResource<FriendsSearchPreferences, SaveFriendsSearchPreferences> = {
  read: signal => friendsClient.preferences(signal),
  save: (value, owner, signal) => friendsClient.savePreferences(value, owner, signal),
  messages: {
    signedOut: 'Sign in to load saved Friends filters.',
    unavailable: 'Friends filters are unavailable. Reload saved filters before saving.',
    conflict: 'Friends filters changed. Reload saved filters to replace this draft before saving.',
    uncertain: 'Friends save could not be confirmed. Changes may already be saved. Reload saved filters before saving again.',
  },
}

/** The signed-in user's Friends filters. */
export function useFriendsPreferences(owner: string | null, accountBusy = false) {
  return usePreferencesResource(owner, accountBusy, friendsPreferences)
}
