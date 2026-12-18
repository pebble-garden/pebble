import { and, asc, eq, inArray, notInArray, or, sql } from 'drizzle-orm'
import type { Onboarding } from '../../../shared/account.js'
import { orderInterests, type DetailAudience, type ProfileCustomization, type SaveProfileCustomization } from '../../../shared/profile-customization.js'
import type { ProfileDetails, SaveProfileDetails } from '../../../shared/profile-details.js'
import { promptsForMode } from '../../../shared/profile-prompts.js'
import type { Profile, ProfileMode, ProfileView, SaveProfile } from '../../../shared/profile.js'
import { checkUsernameWrite } from '../../../shared/username.js'
import { connections } from '../connections/schema.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { gardenCatalog, isGardenItemId } from '../garden/catalog.js'
import { gardenWallets } from '../garden/schema.js'
import { badRequest, conflict, forbidden } from '../http/errors.js'
import { checkRevision } from '../http/revision.js'
import { photos } from '../photos/schema.js'
import { ageOf, isAdultBirthdate } from '../rules/age.js'
import { mayViewProfile, photoAudience } from '../rules/audience.js'
import { liveConnection } from '../rules/connections.js'
import { datingPairAllowed } from '../rules/dating.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from './schema.js'

type Writer = Pick<Deps, 'db' | 'realtime'>

/** The people whose lists name this user: the other side of every connection and request that stands. */
export async function peopleListing(db: Queryable, userId: string) {
  const rows = await db.select({ userA: connections.userA, userB: connections.userB }).from(connections)
    .where(and(or(eq(connections.userA, userId), eq(connections.userB, userId)), liveConnection))
  return rows.map(row => (row.userA === userId ? row.userB : row.userA))
}

const interestsOf = async (db: Queryable, userId: string) =>
  (await db.select({ label: profileInterests.label }).from(profileInterests).where(eq(profileInterests.userId, userId)).orderBy(asc(profileInterests.id)))
    .map(row => row.label)

/** A user's own profile. Null until onboarding has saved one. */
export async function getProfile(db: Queryable, userId: string): Promise<Profile | null> {
  const [row] = await db.select().from(profiles).where(eq(profiles.userId, userId))
  if (!row) return null
  const { username, displayName, bio, birthdate, city } = row
  return { username, displayName, bio, birthdate, city, interests: await interestsOf(db, userId) }
}

/** The username to store: the stored one when it is sent back unchanged, otherwise one that fits the rule. */
function usernameToStore(sent: string, stored: string | undefined) {
  const checked = checkUsernameWrite(sent, stored)
  if ('error' in checked) throw badRequest('invalid_username', checked.error)
  return checked.username
}

function violates(error: unknown, constraint: string) {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const failure = cause as { code?: unknown, constraint?: unknown }
    if (failure.code === '23505' && failure.constraint === constraint) return true
  }
  return false
}

/** Runs a write of `profiles` and answers 409 `username_taken` when someone else holds the name in any case. */
async function claimingUsername<T>(write: () => Promise<T>) {
  try {
    return await write()
  } catch (error) {
    if (violates(error, 'profiles_username_lower_index')) throw conflict('username_taken', 'That username is taken. Choose another.')
    throw error
  }
}

/**
 * Onboarding's one write: creates the user's profile with their name and birthdate, or completes
 * a profile that has no birthdate yet. The birthdate must be an adult's, and once saved it stays:
 * sending the same one again saves the names, a different one is refused. Two requests at once
 * leave one profile.
 */
export function onboard({ db, realtime }: Writer, userId: string, input: Onboarding): Promise<Profile> {
  return claimingUsername(() => db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [stored] = await tx.select({ username: profiles.username, birthdate: profiles.birthdate }).from(profiles).where(eq(profiles.userId, userId))
    const username = usernameToStore(input.username, stored?.username)
    if (!stored?.birthdate && !isAdultBirthdate(input.birthdate)) throw badRequest('underage', 'You must be at least 18 to use Pebble.')
    if (stored?.birthdate && stored.birthdate !== input.birthdate) {
      throw conflict('birthdate_locked', 'Your birthday is already saved. Contact support for corrections.')
    }
    const identity = { username, displayName: input.displayName, birthdate: input.birthdate }
    await tx.insert(profiles).values({ userId, ...identity })
      .onConflictDoUpdate({ target: profiles.userId, set: { ...identity, updatedAt: sql`now()` } })
    await realtime.publish(tx, [userId, ...await peopleListing(tx, userId)], { event: 'changed' })
    return (await getProfile(tx, userId))!
  }))
}

/**
 * Saves everything an onboarded user may change about their profile. Interests that are no
 * longer chosen are deleted and new ones added after the ones that stay.
 */
export function saveProfile({ db, realtime }: Writer, userId: string, input: SaveProfile): Promise<Profile> {
  return claimingUsername(() => db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [stored] = await tx.select({ username: profiles.username, birthdate: profiles.birthdate }).from(profiles).where(eq(profiles.userId, userId))
    if (!stored?.birthdate) throw forbidden('not_onboarded', 'Finish setting up your profile first.')
    const { displayName, bio, city, interests } = input
    await tx.update(profiles).set({ username: usernameToStore(input.username, stored.username), displayName, bio, city, updatedAt: sql`now()` })
      .where(eq(profiles.userId, userId))
    await tx.delete(profileInterests)
      .where(and(eq(profileInterests.userId, userId), interests.length > 0 ? notInArray(profileInterests.label, interests) : undefined))
    if (interests.length > 0) await tx.insert(profileInterests).values(interests.map(label => ({ userId, label }))).onConflictDoNothing()
    await realtime.publish(tx, [userId, ...await peopleListing(tx, userId)], { event: 'changed' })
    return (await getProfile(tx, userId))!
  }))
}

/** A user's education, occupation and languages with their choice to show each; empty at revision 0 until saved. */
export async function getDetails(db: Queryable, userId: string): Promise<ProfileDetails> {
  const [row] = await db.select().from(profileDetails).where(eq(profileDetails.userId, userId))
  return {
    revision: row?.revision ?? 0,
    facts: {
      education: row?.education ?? '',
      occupation: row?.occupation ?? '',
      languages: row?.languages ?? [],
      visibility: { education: row?.showEducation ?? false, occupation: row?.showOccupation ?? false, languages: row?.showLanguages ?? false },
    },
  }
}

/** Saves all details against the revision the client read. The first save creates the row. */
export function saveDetails({ db }: Pick<Deps, 'db'>, userId: string, input: SaveProfileDetails): Promise<ProfileDetails> {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    checkRevision((await getDetails(tx, userId)).revision, input.expectedRevision)
    const { education, occupation, languages, visibility } = input.facts
    const values = { education, occupation, languages, showEducation: visibility.education, showOccupation: visibility.occupation, showLanguages: visibility.languages }
    await tx.insert(profileDetails).values({ userId, revision: 1, ...values })
      .onConflictDoUpdate({ target: profileDetails.userId, set: { ...values, revision: sql`${profileDetails.revision} + 1` } })
    return getDetails(tx, userId)
  })
}

/** Whether a Garden item may be on show: the pebble everyone has, or a movable item its owner has placed. */
const onShow = (item: string, owned: string[]) =>
  item === 'pebble' || (isGardenItemId(item) && gardenCatalog[item].movable && owned.includes(item))

const gardenOf = async (db: Queryable, userId: string) =>
  (await db.select({ owned: gardenWallets.owned }).from(gardenWallets).where(eq(gardenWallets.userId, userId)))[0]?.owned ?? []

/**
 * How a user presents their profile; the defaults at revision 0 until saved. An interest they
 * have since removed is left out of the order, and a Garden item they no longer have placed is
 * not on show: what the owner reads is what others are shown.
 */
export async function getCustomization(db: Queryable, userId: string): Promise<ProfileCustomization> {
  const [row] = await db.select().from(profileCustomizations).where(eq(profileCustomizations.userId, userId))
  if (!row) {
    return {
      revision: 0,
      customization: { interestOrder: [], audiences: { education: 'both', occupation: 'both', languages: 'both' }, gardenItem: null, prompts: [], datingBio: null },
    }
  }
  const interests = await interestsOf(db, userId)
  return {
    revision: row.revision,
    customization: {
      interestOrder: row.interestOrder.filter(label => interests.includes(label)),
      audiences: {
        education: row.educationAudience as DetailAudience,
        occupation: row.occupationAudience as DetailAudience,
        languages: row.languagesAudience as DetailAudience,
      },
      gardenItem: row.gardenItem !== null && onShow(row.gardenItem, await gardenOf(db, userId)) ? row.gardenItem : null,
      prompts: row.prompts,
      datingBio: row.datingBio,
    },
  }
}

/**
 * Saves the whole presentation against the revision the client read. Only interests saved on
 * the profile can be ordered, and only a Garden item the user has placed can go on show.
 */
export function saveCustomization({ db, realtime }: Writer, userId: string, input: SaveProfileCustomization): Promise<ProfileCustomization> {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    const [stored] = await tx.select({ revision: profileCustomizations.revision }).from(profileCustomizations).where(eq(profileCustomizations.userId, userId))
    checkRevision(stored?.revision ?? 0, input.expectedRevision)
    const { interestOrder, audiences, gardenItem, prompts, datingBio } = input.customization
    const interests = await interestsOf(tx, userId)
    if (interestOrder.some(label => !interests.includes(label))) throw badRequest('interest_not_saved', 'Order only the interests saved on your profile.')
    if (gardenItem !== null && !onShow(gardenItem, await gardenOf(tx, userId))) throw badRequest('garden_item_not_owned', 'Choose a Garden item you own.')
    const values = {
      interestOrder, gardenItem, prompts, datingBio,
      educationAudience: audiences.education, occupationAudience: audiences.occupation, languagesAudience: audiences.languages,
    }
    await tx.insert(profileCustomizations).values({ userId, revision: 1, ...values }).onConflictDoUpdate({
      target: profileCustomizations.userId,
      set: { ...values, revision: sql`${profileCustomizations.revision} + 1`, updatedAt: sql`now()` },
    })
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getCustomization(tx, userId)
  })
}

/**
 * What `viewerId` may be shown of each of the given people in one mode, by user id: the content
 * of a discovery card beyond the person's name, and of a profile opened from a list. A person
 * without a profile is left out.
 *
 * The caller decides who is shown at all (discovery's pair rule, or the profile audience). This
 * decides what of them: age instead of the birthdate; each detail only when its owner shows it
 * and shows it in this mode; the prompts of this mode; the owner's order of interests; the Garden
 * item while it is still placed; and photos only for a viewer who may load them. The Dating view
 * (the Dating bio, and details and prompts kept for Dating) is given only to the person
 * themself and to someone Dating may show them to; anyone else who asks for it gets the Friends
 * view.
 */
export async function profileViews(db: Queryable, viewerId: string, mode: ProfileMode, userIds: string[]): Promise<Map<string, ProfileView>> {
  const views = new Map<string, ProfileView>()
  if (userIds.length === 0) return views
  const people = await db.select({
    id: profiles.userId,
    displayName: profiles.displayName,
    bio: profiles.bio,
    city: profiles.city,
    age: ageOf(profiles.birthdate),
    inDating: mode === 'dating'
      ? sql<boolean>`(${profiles.userId} = ${viewerId}::uuid or ${datingPairAllowed(viewerId, profiles.userId)})`
      : sql<boolean>`false`,
    mayLoadPhotos: photoAudience(viewerId, profiles.userId),
    details: profileDetails,
    customization: profileCustomizations,
    owned: gardenWallets.owned,
  }).from(profiles)
    .leftJoin(profileDetails, eq(profileDetails.userId, profiles.userId))
    .leftJoin(profileCustomizations, eq(profileCustomizations.userId, profiles.userId))
    .leftJoin(gardenWallets, eq(gardenWallets.userId, profiles.userId))
    .where(inArray(profiles.userId, userIds))
  const ids = people.map(person => person.id)
  if (ids.length === 0) return views
  const interestRows = await db.select({ userId: profileInterests.userId, label: profileInterests.label }).from(profileInterests)
    .where(inArray(profileInterests.userId, ids)).orderBy(asc(profileInterests.id))
  const photoRows = await db.select({ userId: photos.userId, id: photos.id, caption: photos.caption }).from(photos)
    .where(inArray(photos.userId, ids)).orderBy(asc(photos.position))

  for (const { id, displayName, city, age, details, customization, ...person } of people) {
    const shown = person.inDating ? 'dating' : 'friends'
    const shows = (visible: boolean | undefined, audience: string | undefined) => visible === true && ['both', shown].includes(audience ?? 'both')
    const saved = interestRows.filter(row => row.userId === id).map(row => row.label)
    const ranked = (customization?.interestOrder ?? []).filter(label => saved.includes(label))
    const gardenItem = customization?.gardenItem ?? null
    views.set(id, {
      id,
      displayName,
      age,
      city,
      bio: (person.inDating ? customization?.datingBio : null) ?? person.bio,
      interests: orderInterests(saved, ranked),
      topInterest: ranked[0] ?? null,
      details: {
        education: shows(details?.showEducation, customization?.educationAudience) ? details!.education || null : null,
        occupation: shows(details?.showOccupation, customization?.occupationAudience) ? details!.occupation || null : null,
        languages: shows(details?.showLanguages, customization?.languagesAudience) ? details!.languages : [],
      },
      prompts: promptsForMode(customization?.prompts ?? [], shown),
      gardenItem: gardenItem !== null && onShow(gardenItem, person.owned ?? []) ? gardenItem : null,
      photos: person.mayLoadPhotos ? photoRows.filter(row => row.userId === id).map(({ id: photoId, caption }) => ({ id: photoId, caption })) : [],
    })
  }
  return views
}

/** Another person's profile as `viewerId` may see it, or one's own; null outside the profile audience. */
export async function viewProfile(db: Queryable, viewerId: string, userId: string, mode: ProfileMode): Promise<ProfileView | null> {
  if (!await mayViewProfile(db, viewerId, userId)) return null
  return (await profileViews(db, viewerId, mode, [userId])).get(userId) ?? null
}
