import type { AccountSummary } from '../../../shared/account'
import type { Profile } from '../../../shared/profile'

// Explicit synthetic server data for tests, never a runtime default or bypass.
export const profileFixture: Profile = {
  username: 'fixture', displayName: 'Fixture', bio: null, birthdate: '2000-01-01', city: 'Fixture campus',
  interests: ['Coffee', 'Art', 'Outdoors'],
}
export function accountFixture(profile: Partial<Profile> = {}): AccountSummary {
  return { onboarded: true, profile: { ...profileFixture, ...profile } }
}
