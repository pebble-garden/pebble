import { getTableName, isTable, sql, type SQL } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import { accounts, users } from '../../src/auth/schema.js'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../../src/conversations/schema.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { createDb, type Tx } from '../../src/db/index.js'
import { pendingMigrations } from '../../src/db/migrate.js'
import * as schema from '../../src/db/schema.js'
import { eventPhotoLookups, eventSources, events, ingestionRuns } from '../../src/events/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { gardenLedger, gardenWallets } from '../../src/garden/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { photoBytes, photoGalleries, photos } from '../../src/photos/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../../src/profile/schema.js'
import { pushDevices } from '../../src/push/schema.js'
import { reports } from '../../src/reports/schema.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { settings } from '../../src/settings/schema.js'
import { usageDays, usagePresence } from '../../src/usage/schema.js'
import { mapSnapshot, type Expected, type Plan } from './mapping.js'
import { captionIndex, mapGallery } from './photos.js'
import { Report } from './report.js'
import { DROPPED_TABLES, openSource } from './source.js'

/** The target database cannot take the import; nothing was written. */
export class ImportRefused extends Error {}

/** A check after writing failed; the transaction was rolled back and nothing was written. */
export class CheckFailed extends Error {}

const GALLERY_BATCH = 50
const INSERT_BATCH = 500

/**
 * Copies the old Supabase database at `from` into the new database at `to`, which the migrations
 * have built and which holds no rows. Reads one read-only snapshot, writes everything in one
 * transaction and checks what it wrote before committing, so a failed run leaves nothing behind.
 */
export async function importLegacy({ from, to }: { from: string, to: string }): Promise<Report> {
  const pending = await pendingMigrations(to)
  if (pending.length > 0) throw new ImportRefused(`The target database is missing migrations (${pending.join(', ')}). Run the migrate script on it first.`)

  const report = new Report()
  const source = await openSource(from)
  const { db, pool } = createDb(to, 1)
  try {
    const { snapshot } = source
    for (const [table, reason] of DROPPED_TABLES) report.dropped.push({ table, rows: snapshot.dropped.get(table) ?? null, reason })
    const { plan, expected, carried } = mapSnapshot(snapshot, report)

    await db.transaction(async tx => {
      const filled = await nonEmptyTables(tx)
      if (filled.length > 0) throw new ImportRefused(`The target database is not empty: ${filled.join(', ')} have rows.`)
      for (const [table, rows] of planTables(plan)) await insertAll(tx, table, rows)

      const step = report.step('photo_private.photos + photo_private.captions', 'photo_galleries, photos, photo_bytes')
      const captions = captionIndex(snapshot.captions)
      const photoHashes = new Map<string, string>()
      const planned = { galleries: [] as Array<{ userId: string }>, photos: [] as Array<{ userId: string }> }
      for await (const batch of source.galleries(GALLERY_BATCH)) {
        for (const old of batch) {
          step.read()
          if (!carried.has(old.user_id)) { step.skip('name a user who is not carried over'); continue }
          const mapped = await mapGallery(old, captions)
          if ('problem' in mapped) {
            step.skip('reported for a decision')
            report.decide('photo_private.photos', old.user_id, `${mapped.problem}, outside what the old API stored`)
            continue
          }
          await tx.insert(photoGalleries).values(mapped.gallery)
          if (mapped.photos.length > 0) {
            await tx.insert(photoBytes).values(mapped.bytes)
            await tx.insert(photos).values(mapped.photos)
          }
          for (const [id, hash] of mapped.hashes) photoHashes.set(id, hash)
          planned.galleries.push(mapped.gallery)
          planned.photos.push(...mapped.photos)
          step.written()
        }
      }

      await check(tx, report, plan, planned, expected, photoHashes)
    })
    return report
  } finally {
    await source.close()
    await pool.end()
  }
}

/** Every table of the plan with its rows, in an order that satisfies every foreign key. */
function planTables(plan: Plan): Array<[PgTable, object[]]> {
  return [
    [users, plan.users], [accounts, plan.accounts], [profiles, plan.profiles], [profileInterests, plan.profileInterests],
    [profileDetails, plan.profileDetails], [profileCustomizations, plan.profileCustomizations], [settings, plan.settings],
    [gardenWallets, plan.gardenWallets], [gardenLedger, plan.gardenLedger], [usageDays, plan.usageDays],
    [usagePresence, plan.usagePresence], [blocks, plan.blocks], [reports, plan.reports],
    [searchLocations, plan.searchLocations], [friendsPreferences, plan.friendsPreferences], [datingProfiles, plan.datingProfiles],
    [scheduleSettings, plan.scheduleSettings], [availabilityWindows, plan.availabilityWindows], [connections, plan.connections],
    [sentConnectionRequests, plan.sentConnectionRequests], [conversations, plan.conversations],
    [conversationParticipants, plan.conversationParticipants], [messages, plan.messages], [events, plan.events],
    [eventSources, plan.eventSources], [eventPhotoLookups, plan.eventPhotoLookups], [ingestionRuns, plan.ingestionRuns],
    [pushDevices, plan.pushDevices],
  ]
}

async function insertAll(tx: Tx, table: PgTable, rows: object[]) {
  // Identity ids are given out in the order of the rows, which is the old order.
  for (let start = 0; start < rows.length; start += INSERT_BATCH) await tx.insert(table).values(rows.slice(start, start + INSERT_BATCH))
}

async function nonEmptyTables(tx: Tx) {
  const filled: string[] = []
  for (const table of Object.values<unknown>(schema).filter(isTable)) {
    const { rows } = await tx.execute<{ filled: boolean }>(sql`select exists (select 1 from ${table}) as filled`)
    if (rows[0]!.filled) filled.push(getTableName(table))
  }
  return filled
}

type Counts = Map<string, number>

function countBy<Row>(rows: readonly Row[], key: (row: Row) => string | null | undefined): Counts {
  const counts: Counts = new Map()
  for (const row of rows) {
    const value = key(row)
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return counts
}

async function countIn(tx: Tx, table: PgTable, column: PgColumn | SQL): Promise<Counts> {
  const { rows } = await tx.execute<{ key: string, n: number }>(sql`select ${column}::text as key, count(*)::int as n from ${table} where ${column} is not null group by 1`)
  return new Map(rows.map(row => [row.key, row.n]))
}

function differences(expected: Counts, actual: Counts) {
  return [...new Set([...expected.keys(), ...actual.keys()])].filter(key => (expected.get(key) ?? 0) !== (actual.get(key) ?? 0))
}

/**
 * Compares what was written with what was meant to be written and with the old data. Any
 * difference throws, which rolls the import back.
 */
async function check(tx: Tx, report: Report, plan: Plan, planned: { galleries: Array<{ userId: string }>, photos: Array<{ userId: string }> }, expected: Expected, photoHashes: Map<string, string>) {
  const failures: string[] = []
  const tables: Array<[PgTable, number]> = [...planTables(plan).map(([table, rows]) => [table, rows.length] as [PgTable, number]),
    [photoGalleries, planned.galleries.length], [photos, planned.photos.length], [photoBytes, planned.photos.length]]
  let rowCount = 0
  for (const [table, count] of tables) {
    const actual = await tx.$count(table)
    rowCount += actual
    if (actual !== count) failures.push(`${getTableName(table)} has ${actual} rows, ${count} were planned`)
  }
  report.checks.push({ name: 'rows per table', detail: `${tables.length} tables, ${rowCount} rows` })

  const perUser: Array<[PgTable, PgColumn | SQL, Counts]> = [
    [accounts, accounts.userId, countBy(plan.accounts, row => row.userId)],
    [profiles, profiles.userId, countBy(plan.profiles, row => row.userId)],
    [profileInterests, profileInterests.userId, countBy(plan.profileInterests, row => row.userId)],
    [profileDetails, profileDetails.userId, countBy(plan.profileDetails, row => row.userId)],
    [profileCustomizations, profileCustomizations.userId, countBy(plan.profileCustomizations, row => row.userId)],
    [photoGalleries, photoGalleries.userId, countBy(planned.galleries, row => row.userId)],
    [photos, photos.userId, countBy(planned.photos, row => row.userId)],
    [photoBytes, photoBytes.userId, countBy(planned.photos, row => row.userId)],
    [settings, settings.userId, countBy(plan.settings, row => row.userId)],
    [gardenWallets, gardenWallets.userId, countBy(plan.gardenWallets, row => row.userId)],
    [gardenLedger, gardenLedger.userId, countBy(plan.gardenLedger, row => row.userId)],
    [usageDays, usageDays.userId, countBy(plan.usageDays, row => row.userId)],
    [usagePresence, usagePresence.userId, countBy(plan.usagePresence, row => row.userId)],
    [blocks, blocks.blockerId, countBy(plan.blocks, row => row.blockerId)],
    [reports, reports.reporterId, countBy(plan.reports, row => row.reporterId)],
    [searchLocations, searchLocations.userId, countBy(plan.searchLocations, row => row.userId)],
    [friendsPreferences, friendsPreferences.userId, countBy(plan.friendsPreferences, row => row.userId)],
    [datingProfiles, datingProfiles.userId, countBy(plan.datingProfiles, row => row.userId)],
    [scheduleSettings, scheduleSettings.userId, countBy(plan.scheduleSettings, row => row.userId)],
    [availabilityWindows, availabilityWindows.userId, countBy(plan.availabilityWindows, row => row.userId)],
    [connections, connections.userA, countBy(plan.connections, row => row.userA)],
    [connections, connections.userB, countBy(plan.connections, row => row.userB)],
    [sentConnectionRequests, sentConnectionRequests.userId, countBy(plan.sentConnectionRequests, row => row.userId)],
    [conversationParticipants, conversationParticipants.userId, countBy(plan.conversationParticipants, row => row.userId)],
    [messages, messages.senderId, countBy(plan.messages, row => row.senderId)],
    [pushDevices, pushDevices.userId, countBy(plan.pushDevices, row => row.userId)],
  ]
  for (const [table, column, counts] of perUser) {
    const wrong = differences(counts, await countIn(tx, table, column))
    if (wrong.length > 0) failures.push(`${getTableName(table)}: the rows of ${wrong.length} users differ in number from the plan, for example user ${wrong[0]}`)
  }
  report.checks.push({ name: 'rows per user', detail: `${plan.users.length} users across ${perUser.length} user columns` })

  const { rows: wallets } = await tx.execute<{ user_id: string, balance: number, ledger_sum: number }>(sql`
    select ${gardenWallets.userId} as user_id, ${gardenWallets.balance} as balance,
      coalesce((select sum(${gardenLedger.amount}) from ${gardenLedger} where ${gardenLedger.userId} = ${gardenWallets.userId}), 0)::int as ledger_sum
    from ${gardenWallets}`)
  for (const wallet of wallets) {
    const old = expected.wallets.get(wallet.user_id)
    // Equal to the old balance and the old ledger sum: a wallet that matched its ledger still does,
    // and one that did not is in the report's notes.
    if (!old || old.balance !== wallet.balance || old.ledgerSum !== wallet.ledger_sum) failures.push(`garden wallet ${wallet.user_id} does not match the old wallet and ledger`)
  }
  report.checks.push({ name: 'garden wallets against their ledgers', detail: `${wallets.length} wallets, balances and ledger sums equal to the old ones` })

  const { rows: stored } = await tx.execute<{ id: string, hash: string }>(sql`select ${photoBytes.photoId} as id, encode(sha256(${photoBytes.bytes}), 'hex') as hash from ${photoBytes}`)
  const wrongPhotos = stored.filter(photo => photoHashes.get(photo.id) !== photo.hash)
  if (wrongPhotos.length > 0 || stored.length !== photoHashes.size) failures.push(`${wrongPhotos.length} photos differ from the old bytes`)
  report.checks.push({ name: 'photo bytes', detail: `${stored.length} photos, SHA-256 equal to the old image` })

  const { rows: credentials } = await tx.execute<{ user_id: string, password: string }>(sql`select ${accounts.userId} as user_id, ${accounts.password} as password from ${accounts} where ${accounts.providerId} = 'credential'`)
  const wrongPasswords = credentials.filter(account => expected.passwords.get(account.user_id) !== account.password)
  if (wrongPasswords.length > 0 || credentials.length !== expected.passwords.size) failures.push(`${wrongPasswords.length} password hashes differ from the old ones`)
  report.checks.push({ name: 'password hashes', detail: `${credentials.length} hashes equal to the old ones` })

  if (failures.length > 0) throw new CheckFailed(`The checks after writing failed, so nothing was written:\n${failures.map(failure => `  ${failure}`).join('\n')}`)
}
