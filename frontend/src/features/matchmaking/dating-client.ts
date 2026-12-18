import { ConnectionStateSchema } from '../../../../shared/connections'
import { DatingPreferencesSchema, type SaveDatingPreferences } from '../../../../shared/dating'
import { DatingRecommendationsSchema, DatingStatusSchema, type SetDatingEnabled } from '../../../../shared/dating-live'
import { authorizedRequest } from '../../auth/authorizedRequest'

const user = (userId: string) => encodeURIComponent(userId)

/** Dating: the signed-in user's details, search and status, the people it shows them, and asking to connect. */
export const datingClient = {
  preferences: (signal?: AbortSignal) => authorizedRequest('/api/dating/preferences', DatingPreferencesSchema, { signal }),
  /** Saves the details and the search, for the user who was signed in when the screen read them. Never switches Dating on or off. */
  savePreferences: (value: SaveDatingPreferences, expectedUserId: string, signal?: AbortSignal) =>
    authorizedRequest('/api/dating/preferences', DatingPreferencesSchema, { method: 'PUT', body: value, signal, expectedUserId }),
  status: (signal?: AbortSignal) => authorizedRequest('/api/dating/status', DatingStatusSchema, { signal }),
  /** Switches taking part on or off; switching on is refused with `dating_setup_required` until the user is eligible. */
  setEnabled: (value: SetDatingEnabled) => authorizedRequest('/api/dating/enabled', DatingStatusSchema, { method: 'PUT', body: value }),
  /** The next people to show, leaving out those already shown. */
  recommendations: (excludedIds: string[], signal?: AbortSignal) =>
    authorizedRequest('/api/dating/recommendations', DatingRecommendationsSchema, { body: { excludedIds, limit: 10 }, signal }),
  /** Asks to connect; connects the two at once when the other had already asked. */
  request: (userId: string) => authorizedRequest(`/api/dating/requests/${user(userId)}`, ConnectionStateSchema, { method: 'POST' }),
}
