import { sql, type SQL } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { notBlocked } from './blocks.js'
import { contactAllowed, requestPending } from './connections.js'
import { datingPairAllowed } from './dating.js'
import { discoverable } from './discovery.js'
import { friendsPairAllowed } from './friends.js'
import { holds, ref, type UserRef } from './sql.js'

/**
 * Who may see a person's name and profile: the person, their contacts, and the other side of a
 * waiting request while both are discoverable. Anyone else gets no name and no profile. A block
 * in either direction hides everything.
 */
export function profileAudience(viewer: UserRef, person: UserRef): SQL<boolean> {
  return sql`(${ref(viewer)} = ${ref(person)} or ${contactAllowed(viewer, person)}
    or (${requestPending(viewer, person)} and ${notBlocked(viewer, person)} and ${discoverable(viewer)} and ${discoverable(person)}))`
}

/**
 * Who may load a person's photos: whoever may see their profile, and whoever Friends or Dating
 * may show them to right now.
 */
export function photoAudience(viewer: UserRef, owner: UserRef): SQL<boolean> {
  return sql`(${profileAudience(viewer, owner)} or ${friendsPairAllowed(viewer, owner)} or ${datingPairAllowed(viewer, owner)})`
}

export const mayViewProfile = (db: Queryable, viewerId: string, personId: string) => holds(db, profileAudience(viewerId, personId))
export const mayViewPhotos = (db: Queryable, viewerId: string, ownerId: string) => holds(db, photoAudience(viewerId, ownerId))
