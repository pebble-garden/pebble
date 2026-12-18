import { SettingsSchema, type SaveSettings } from '../../../../shared/settings'
import { authorizedRequest } from '../../auth/authorizedRequest'

// Both calls name the user they are made for, so nothing is read or saved for an account that
// has since signed out or been replaced.

/** The user's switches and their revision: 0 until the first save. */
export const readSettings = (userId: string, signal?: AbortSignal) =>
  authorizedRequest('/api/settings', SettingsSchema, { signal, expectedUserId: userId })

/**
 * Saves every switch together and answers with what is now stored. Rejects with code
 * `revision_conflict` when the settings changed since `expectedRevision` was read.
 */
export const saveSettings = (userId: string, draft: SaveSettings) =>
  authorizedRequest('/api/settings', SettingsSchema, { method: 'PUT', body: draft, expectedUserId: userId })
