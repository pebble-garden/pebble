import type { Person } from '../../../../shared/api'

/** What a screen calls someone: their name, or a neutral one when the user may not see it. */
export const personName = (person: Person) => person.displayName ?? 'Unavailable account'
