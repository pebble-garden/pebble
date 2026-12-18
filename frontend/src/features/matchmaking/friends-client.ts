import { ConnectionStateSchema } from '../../../../shared/connections'
import { FriendsRecommendationsSchema, FriendsStatusSchema } from '../../../../shared/friends-discovery'
import { FriendsSearchPreferencesSchema, type SaveFriendsSearchPreferences } from '../../../../shared/friends-search-preferences'
import { authorizedRequest } from '../../auth/authorizedRequest'

const user = (userId: string) => encodeURIComponent(userId)

/** Friends discovery: the signed-in user's preferences and status, the people it shows them, and asking to connect. */
export const friendsClient = {
  preferences: (signal?: AbortSignal) => authorizedRequest('/api/friends/preferences', FriendsSearchPreferencesSchema, { signal }),
  /** Saves the whole of the preferences, for the user who was signed in when the screen read them. */
  savePreferences: (value: SaveFriendsSearchPreferences, expectedUserId: string, signal?: AbortSignal) =>
    authorizedRequest('/api/friends/preferences', FriendsSearchPreferencesSchema, { method: 'PUT', body: value, signal, expectedUserId }),
  status: (signal?: AbortSignal) => authorizedRequest('/api/friends/status', FriendsStatusSchema, { signal }),
  /** Starts showing the user in Friends; refused with `friends_setup_required` while something else is missing. */
  start: () => authorizedRequest('/api/friends/start', FriendsStatusSchema, { method: 'POST' }),
  /** The next people to show, leaving out those already shown. */
  recommendations: (excludedIds: string[], signal?: AbortSignal) =>
    authorizedRequest('/api/friends/recommendations', FriendsRecommendationsSchema, { body: { excludedIds, limit: 10 }, signal }),
  /** Asks to connect; connects the two at once when the other had already asked. */
  request: (userId: string) => authorizedRequest(`/api/friends/requests/${user(userId)}`, ConnectionStateSchema, { method: 'POST' }),
}
