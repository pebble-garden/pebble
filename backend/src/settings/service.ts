import { eq, sql } from 'drizzle-orm'
import type { SaveSettings, Settings, SettingsValues } from '../../../shared/settings.js'
import type { Deps } from '../context.js'
import type { Queryable } from '../db/index.js'
import { lockUsers } from '../db/locks.js'
import { checkRevision } from '../http/revision.js'
import { settings } from './schema.js'

/** What a user who has saved nothing has: the defaults of the table's columns. */
const DEFAULTS: SettingsValues = {
  notifications: true,
  availability: true,
  discoverable: true,
  location: false,
  messages: false,
  matches: false,
  friendsDiscovery: true,
  datingDiscovery: true,
}

/** A user's switches; the defaults at revision 0 until they save. */
export async function getSettings(db: Queryable, userId: string): Promise<Settings> {
  const [row] = await db.select().from(settings).where(eq(settings.userId, userId))
  if (!row) return { revision: 0, settings: DEFAULTS }
  const { notifications, availability, discoverable, location, messages, matches, friendsDiscovery, datingDiscovery } = row
  return { revision: row.revision, settings: { notifications, availability, discoverable, location, messages, matches, friendsDiscovery, datingDiscovery } }
}

/** Saves every switch against the revision the client read. The first save creates the row. */
export function saveSettings({ db, realtime }: Pick<Deps, 'db' | 'realtime'>, userId: string, input: SaveSettings) {
  return db.transaction(async tx => {
    await lockUsers(tx, userId)
    checkRevision((await getSettings(tx, userId)).revision, input.expectedRevision)
    await tx.insert(settings).values({ userId, revision: 1, ...input.settings }).onConflictDoUpdate({
      target: settings.userId,
      set: { ...input.settings, revision: sql`${settings.revision} + 1`, updatedAt: sql`now()` },
    })
    await realtime.publish(tx, [userId], { event: 'changed' })
    return getSettings(tx, userId)
  })
}
