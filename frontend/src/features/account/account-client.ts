import { z } from 'zod'
import { AccountSummarySchema, type Onboarding } from '../../../../shared/account'
import { ProfileSchema, type Profile, type SaveProfile } from '../../../../shared/profile'
import { authorizedRequest } from '../../auth/authorizedRequest'

/** The account summary: the profile, and whether onboarding is done. */
export function readAccount(userId: string, signal?: AbortSignal) {
  return authorizedRequest('/api/account', AccountSummarySchema, { signal, expectedUserId: userId })
}

/** Onboarding's one save: names and birthday. Answers with the account summary. */
export function onboard(userId: string, input: Onboarding) {
  return authorizedRequest('/api/account/onboarding', AccountSummarySchema, { body: input, expectedUserId: userId })
}

/** Saves the whole editable profile. Answers with what was stored. */
export function saveProfile(userId: string, input: SaveProfile) {
  return authorizedRequest('/api/profile', ProfileSchema, { method: 'PUT', body: input, expectedUserId: userId })
}

/** Deletes the signed-in account. Resolves when it is gone. */
export function deleteMyAccount() {
  return authorizedRequest('/api/account', z.null(), { method: 'DELETE', body: { confirm: 'DELETE' } })
}

/** The part of a profile its owner saves with `saveProfile`. */
export function editableProfile({ username, displayName, bio, city, interests }: Profile): SaveProfile {
  return { username, displayName, bio, city, interests }
}
