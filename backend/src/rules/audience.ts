import { sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Queryable } from '../db/index.js'
import { photos } from '../photos/schema.js'
import { profiles } from '../profile/schema.js'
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

/**
 * A person's display name as the viewer may see it: null when the viewer is outside the profile
 * audience. For the `displayName` of a `Person` (shared/api.ts) in any listing.
 */
export function visibleName(viewer: UserRef, person: UserRef): SQL<string | null> {
  const p = alias(profiles, 'visible_profile')
  return sql`(select ${p.displayName} from ${profiles} as ${p} where ${p.userId} = ${ref(person)} and ${profileAudience(viewer, person)})`
}

/**
 * The id of a person's primary photo as the viewer may load it: null when they have none or the
 * viewer is outside the photo audience. For the `photoId` of a `Person` in any listing.
 */
export function visiblePhotoId(viewer: UserRef, person: UserRef): SQL<string | null> {
  const ph = alias(photos, 'visible_photo')
  return sql`(select ${ph.id} from ${photos} as ${ph} where ${ph.userId} = ${ref(person)} and ${ph.position} = 1 and ${photoAudience(viewer, person)})`
}

export const mayViewProfile = (db: Queryable, viewerId: string, personId: string) => holds(db, profileAudience(viewerId, personId))
export const mayViewPhotos = (db: Queryable, viewerId: string, ownerId: string) => holds(db, photoAudience(viewerId, ownerId))
