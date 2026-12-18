import { accounts, users } from '../../src/auth/schema.js'
import { blocks } from '../../src/blocks/schema.js'
import { connections, sentConnectionRequests } from '../../src/connections/schema.js'
import { conversationParticipants, conversations, messages } from '../../src/conversations/schema.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { eventPhotoLookups, eventSources, events, ingestionRuns } from '../../src/events/schema.js'
import { friendsPreferences } from '../../src/friends/schema.js'
import { gardenLedger, gardenWallets, type GardenSnapshot } from '../../src/garden/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../../src/profile/schema.js'
import type { ProfilePrompt } from '../../../shared/profile-prompts.js'
import { pushDevices } from '../../src/push/schema.js'
import { reports } from '../../src/reports/schema.js'
import { datingTargetColumns } from '../../src/rules/dating.js'
import { availabilityWindows, scheduleSettings } from '../../src/schedule/schema.js'
import { settings } from '../../src/settings/schema.js'
import { usageDays, usagePresence } from '../../src/usage/schema.js'
import { stableId } from './ids.js'
import type { Report } from './report.js'
import type { OldLocationRef, OldProfile, Snapshot } from './source.js'

// Turns the old snapshot into the rows of the new tables, following docs/DATA-MIGRATION.md.
// Photos are mapped separately (`photos.ts`) because their bytes are read in batches.

type Row<Table extends { $inferInsert: object }> = Table['$inferInsert']

/** The rows to write, in an order that satisfies every foreign key. */
export interface Plan {
  users: Row<typeof users>[]
  accounts: Row<typeof accounts>[]
  profiles: Row<typeof profiles>[]
  profileInterests: Row<typeof profileInterests>[]
  profileDetails: Row<typeof profileDetails>[]
  profileCustomizations: Row<typeof profileCustomizations>[]
  settings: Row<typeof settings>[]
  gardenWallets: Row<typeof gardenWallets>[]
  gardenLedger: Row<typeof gardenLedger>[]
  usageDays: Row<typeof usageDays>[]
  usagePresence: Row<typeof usagePresence>[]
  blocks: Row<typeof blocks>[]
  reports: Row<typeof reports>[]
  searchLocations: Row<typeof searchLocations>[]
  friendsPreferences: Row<typeof friendsPreferences>[]
  datingProfiles: Row<typeof datingProfiles>[]
  scheduleSettings: Row<typeof scheduleSettings>[]
  availabilityWindows: Row<typeof availabilityWindows>[]
  connections: Row<typeof connections>[]
  sentConnectionRequests: Row<typeof sentConnectionRequests>[]
  conversations: Row<typeof conversations>[]
  conversationParticipants: Row<typeof conversationParticipants>[]
  messages: Row<typeof messages>[]
  events: Row<typeof events>[]
  eventSources: Row<typeof eventSources>[]
  eventPhotoLookups: Row<typeof eventPhotoLookups>[]
  ingestionRuns: Row<typeof ingestionRuns>[]
  pushDevices: Row<typeof pushDevices>[]
}

/** What the checks after writing compare the new database with. */
export interface Expected {
  // The old password hash of every user given a credential account. Never printed.
  passwords: Map<string, string>
  // The old balance and ledger sum of every wallet carried over.
  wallets: Map<string, { balance: number, ledgerSum: number }>
}

const BCRYPT = /^\$2[aby]\$/
// Code points, as Postgres's char_length counts them.
const length = (value: string) => [...value].length
const byOldId = (left: { id: number }, right: { id: number }) => left.id - right.id

/** The four account switches, when `value` is exactly those four booleans; otherwise null. */
export function accountMasters(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const keys = ['notifications', 'availability', 'discoverable', 'location'] as const
  const entries = Object.entries(value)
  if (entries.length !== keys.length || !keys.every(key => typeof (value as Record<string, unknown>)[key] === 'boolean')) return null
  return value as Record<typeof keys[number], boolean>
}

export function mapSnapshot(old: Snapshot, report: Report): { plan: Plan, expected: Expected, carried: Set<string> } {
  const { now } = old
  const plan: Plan = {
    users: [], accounts: [], profiles: [], profileInterests: [], profileDetails: [], profileCustomizations: [],
    settings: [], gardenWallets: [], gardenLedger: [], usageDays: [], usagePresence: [], blocks: [], reports: [],
    searchLocations: [], friendsPreferences: [], datingProfiles: [], scheduleSettings: [], availabilityWindows: [],
    connections: [], sentConnectionRequests: [], conversations: [], conversationParticipants: [], messages: [],
    events: [], eventSources: [], eventPhotoLookups: [], ingestionRuns: [], pushDevices: [],
  }
  const expected: Expected = { passwords: new Map(), wallets: new Map() }
  const NOT_CARRIED = 'name a user who is not carried over'

  // Accounts.
  const carried = new Set<string>()
  const userCreated = new Map<string, Date>()
  {
    const step = report.step('auth.users', 'users')
    const eligible = old.users.filter(user => !user.deleted && !user.is_anonymous && user.email)
    const holders = new Map<string, number>()
    for (const user of eligible) holders.set(user.email!.toLowerCase(), (holders.get(user.email!.toLowerCase()) ?? 0) + 1)
    for (const user of old.users) {
      step.read()
      if (user.deleted) step.skip('deleted')
      else if (user.is_anonymous) step.skip('anonymous')
      else if (!user.email) step.skip('no email address')
      else if (holders.get(user.email.toLowerCase())! > 1) {
        step.skip('reported for a decision')
        report.decide('auth.users', user.id, 'another user has the same address in another case')
      } else {
        const createdAt = user.created_at ?? now
        carried.add(user.id)
        userCreated.set(user.id, createdAt)
        plan.users.push({
          id: user.id,
          email: user.email.toLowerCase(),
          emailVerified: user.email_verified,
          name: '',
          image: null,
          bannedUntil: user.banned_until,
          createdAt,
          updatedAt: user.updated_at ?? createdAt,
        })
        step.written()
      }
    }
  }
  const createdAtOf = (userId: string) => userCreated.get(userId)!
  const isCarried = (...userIds: Array<string | null>) => userIds.every(id => id !== null && carried.has(id))

  {
    const step = report.step('auth.users.encrypted_password', 'accounts (credential)')
    for (const user of old.users) {
      if (!carried.has(user.id)) continue
      step.read()
      if (!user.encrypted_password) {
        step.skip('no password: signs in with Google, or sets one through "forgot password"')
      } else if (!BCRYPT.test(user.encrypted_password)) {
        step.skip('reported for a decision')
        report.decide('auth.users', user.id, 'the password hash is not bcrypt')
      } else {
        const createdAt = createdAtOf(user.id)
        plan.accounts.push({
          id: stableId('account', user.id, 'credential'),
          userId: user.id,
          providerId: 'credential',
          accountId: user.id,
          password: user.encrypted_password,
          createdAt,
          updatedAt: user.updated_at ?? createdAt,
        })
        expected.passwords.set(user.id, user.encrypted_password)
        step.written()
      }
    }
  }
  {
    const step = report.step('auth.identities', 'accounts (google)')
    for (const identity of old.identities) {
      step.read()
      if (!carried.has(identity.user_id)) step.skip(NOT_CARRIED)
      else if (identity.provider === 'email') step.skip('email identity: the password is the whole of it')
      else if (identity.provider !== 'google') step.skip(`provider ${identity.provider} is not offered`)
      else {
        const createdAt = identity.created_at ?? createdAtOf(identity.user_id)
        plan.accounts.push({
          id: stableId('account', identity.user_id, 'google', identity.provider_id),
          userId: identity.user_id,
          providerId: 'google',
          accountId: identity.provider_id,
          createdAt,
          updatedAt: identity.updated_at ?? createdAt,
        })
        step.written()
      }
    }
  }

  // Profiles.
  const oldProfiles = new Map(old.profiles.map(profile => [profile.id, profile]))
  const profileCreated = new Map<string, Date>()
  {
    const step = report.step('public.account_profiles + public.profiles', 'profiles')
    const candidates: Array<Row<typeof profiles>> = []
    for (const profile of old.profiles) {
      step.read()
      if (!carried.has(profile.id)) { step.skip(NOT_CARRIED); continue }
      const row = profileRow(profile, createdAtOf(profile.id))
      const problem = profileProblem(row)
      if (problem) {
        step.skip('reported for a decision')
        report.decide('profiles', profile.id, problem)
      } else candidates.push(row)
    }
    const owners = new Map<string, number>()
    for (const row of candidates) owners.set(row.username.toLowerCase(), (owners.get(row.username.toLowerCase()) ?? 0) + 1)
    for (const row of candidates) {
      if (owners.get(row.username.toLowerCase())! > 1) {
        step.skip('reported for a decision')
        report.decide('profiles', row.userId, 'another user has the same username in another case')
      } else {
        plan.profiles.push(row)
        profileCreated.set(row.userId, row.createdAt as Date)
        step.written()
      }
    }
  }
  {
    const step = report.step('public.user_interests', 'profile_interests')
    const seen = new Set<string>()
    for (const interest of [...old.interests].sort(byOldId)) {
      step.read()
      const label = interest.text.trim()
      if (!carried.has(interest.profile_id)) step.skip(NOT_CARRIED)
      else if (length(label) > 120) step.skip('longer than 120 characters: never counted as an interest')
      else if (seen.has(`${interest.profile_id}\n${label}`)) step.skip('the same label as an older interest of the user')
      else {
        seen.add(`${interest.profile_id}\n${label}`)
        plan.profileInterests.push({
          userId: interest.profile_id,
          label,
          createdAt: interest.created_at ?? profileCreated.get(interest.profile_id) ?? createdAtOf(interest.profile_id),
        })
        step.written()
      }
    }
  }
  {
    const step = report.step('public.profile_details', 'profile_details')
    for (const { user_id, revision, facts } of old.details) {
      step.read()
      if (!carried.has(user_id)) { step.skip(NOT_CARRIED); continue }
      plan.profileDetails.push({
        userId: user_id,
        revision,
        education: facts.education,
        occupation: facts.occupation,
        languages: facts.languages,
        showEducation: facts.visibility.education,
        showOccupation: facts.visibility.occupation,
        showLanguages: facts.visibility.languages,
      })
      step.written()
    }
  }
  {
    const step = report.step('public.profile_customization', 'profile_customizations')
    for (const { user_id, revision, customization, updated_at } of old.customizations) {
      step.read()
      if (!carried.has(user_id)) { step.skip(NOT_CARRIED); continue }
      plan.profileCustomizations.push({
        userId: user_id,
        revision,
        interestOrder: customization.interestOrder,
        educationAudience: customization.audiences.education,
        occupationAudience: customization.audiences.occupation,
        languagesAudience: customization.audiences.languages,
        gardenItem: customization.gardenItem,
        prompts: (customization.prompts ?? []) as ProfilePrompt[],
        datingBio: customization.datingBio ?? null,
        updatedAt: updated_at,
      })
      step.written()
    }
  }

  // Settings.
  const accountSettings = new Map(old.accountSettings.map(row => [row.user_id, row]))
  const detailedSettings = new Map(old.detailedSettings.map(row => [row.user_id, row]))
  {
    const step = report.step('public.account_settings + public.detailed_settings', 'settings')
    const owners = [...new Set([...accountSettings.keys(), ...detailedSettings.keys(), ...oldProfiles.keys()])].sort()
    for (const userId of owners) {
      step.read()
      if (!carried.has(userId)) { step.skip(NOT_CARRIED); continue }
      const account = accountSettings.get(userId)
      const detailed = detailedSettings.get(userId)
      // The old rules read switches they could not read as off, so such a user stays hidden.
      const masters = accountMasters(account?.settings) ?? { notifications: false, availability: true, discoverable: false, location: false }
      plan.settings.push({
        userId,
        revision: detailed?.revision ?? 1,
        notifications: masters.notifications,
        availability: masters.availability,
        discoverable: masters.discoverable && oldProfiles.get(userId)?.is_active !== false,
        location: masters.location,
        ...(detailed && {
          messages: detailed.settings.messages,
          matches: detailed.settings.matches,
          friendsDiscovery: detailed.settings.friendsDiscovery,
          datingDiscovery: detailed.settings.datingDiscovery,
        }),
        updatedAt: account?.updated_at ?? now,
      })
      step.written()
    }
  }

  // The Garden.
  {
    const step = report.step('garden_private.wallets', 'garden_wallets')
    const ledgerSums = new Map<string, number>()
    for (const entry of old.ledger) ledgerSums.set(entry.owner, (ledgerSums.get(entry.owner) ?? 0) + entry.amount)
    for (const wallet of old.wallets) {
      step.read()
      if (!carried.has(wallet.owner)) { step.skip(NOT_CARRIED); continue }
      plan.gardenWallets.push({
        userId: wallet.owner,
        balance: wallet.balance,
        revision: wallet.revision,
        owned: wallet.owned,
        unlocks: wallet.unlocks,
        positions: wallet.positions,
        costs: wallet.costs,
        undo: wallet.undo as GardenSnapshot[],
        createdAt: wallet.created_at,
      })
      const ledgerSum = ledgerSums.get(wallet.owner) ?? 0
      expected.wallets.set(wallet.owner, { balance: wallet.balance, ledgerSum })
      if (ledgerSum !== wallet.balance) report.notes.push(`garden wallet ${wallet.owner}: balance ${wallet.balance} differs from its ledger sum ${ledgerSum} in the old data; both are copied as they are`)
      step.written()
    }
  }
  {
    const step = report.step('garden_private.ledger', 'garden_ledger')
    for (const entry of old.ledger) {
      step.read()
      if (!expected.wallets.has(entry.owner)) { step.skip(carried.has(entry.owner) ? 'no wallet' : NOT_CARRIED); continue }
      plan.gardenLedger.push({ userId: entry.owner, key: entry.key, amount: entry.amount, createdAt: entry.created_at })
      step.written()
    }
  }

  // Usage.
  {
    const step = report.step('usage_private.daily', 'usage_days')
    for (const day of old.usageDays) {
      step.read()
      if (!carried.has(day.user_id)) { step.skip(NOT_CARRIED); continue }
      plan.usageDays.push({ userId: day.user_id, day: day.day, seconds: day.seconds, profileOpens: day.profile_opens })
      step.written()
    }
  }
  {
    const step = report.step('usage_private.presence', 'usage_presence')
    for (const presence of old.presence) {
      step.read()
      if (!carried.has(presence.user_id)) { step.skip(NOT_CARRIED); continue }
      plan.usagePresence.push({ userId: presence.user_id, lastBeat: presence.last_beat })
      step.written()
    }
  }

  // Blocks and reports.
  {
    const step = report.step('public.blocks', 'blocks')
    for (const block of old.blocks) {
      step.read()
      if (!isCarried(block.blocker_id, block.blocked_id)) step.skip(NOT_CARRIED)
      else if (block.blocker_id === block.blocked_id) step.skip('a block on oneself')
      else {
        plan.blocks.push({ blockerId: block.blocker_id, blockedId: block.blocked_id, createdAt: block.created_at ?? now })
        step.written()
      }
    }
  }
  {
    const step = report.step('safety_private.reports', 'reports')
    for (const filed of old.reports) {
      step.read()
      if (filed.actor_id === filed.target_id) { step.skip('a report on oneself'); continue }
      plan.reports.push({
        id: filed.id,
        // A report outlives the account that filed it.
        reporterId: carried.has(filed.actor_id) ? filed.actor_id : null,
        requestId: filed.request_id,
        targetId: filed.target_id,
        reason: filed.reason,
        context: filed.context,
        receivedAt: filed.received_at,
      })
      step.written()
    }
  }

  // Search locations and the preferences that point at them.
  const carriedLocations = new Set<string>()
  {
    const step = report.step('public.friends_search_location_refs + public.dating_search_location_refs', 'search_locations')
    const pointers = new Map<string, SearchAreaPointer>()
    for (const { user_id, preferences } of old.friendsPreferences) {
      const area = preferences.searchArea
      if (area.resolvedLocationRef) pointers.set(`friends\n${area.resolvedLocationRef}`, { userId: user_id, source: area.source, areaLabel: area.areaLabel ?? null })
    }
    for (const { user_id, search } of old.datingAggregates) {
      const area = search?.searchArea
      if (area?.resolvedLocationRef) pointers.set(`dating\n${area.resolvedLocationRef}`, { userId: user_id, source: area.source, areaLabel: area.areaLabel ?? null })
    }
    for (const ref of old.locationRefs) {
      step.read()
      const pointer = pointers.get(`${ref.mode}\n${ref.id}`)
      if (!carried.has(ref.user_id)) { step.skip(NOT_CARRIED); continue }
      if (!pointer || pointer.userId !== ref.user_id) { step.skip('no preferences point at it'); continue }
      const origin = usableOrigin(ref, pointer, oldProfiles.get(ref.user_id), accountMasters(accountSettings.get(ref.user_id)?.settings), now)
      if (!origin) { step.skip('no longer usable under the old rule'); continue }
      plan.searchLocations.push({
        id: ref.id,
        userId: ref.user_id,
        mode: ref.mode,
        origin,
        areaLabel: ref.area_label,
        location: { latitude: ref.latitude, longitude: ref.longitude },
        requestId: null,
        createdAt: ref.issued_at!,
        expiresAt: ref.expires_at!,
      })
      carriedLocations.add(`${ref.mode}\n${ref.id}`)
      step.written()
    }
  }
  const carriedLocation = (mode: 'friends' | 'dating', id: string | null | undefined) =>
    (id && carriedLocations.has(`${mode}\n${id}`) ? id : null)
  {
    const step = report.step('public.friends_search_preferences', 'friends_preferences')
    for (const { user_id, revision, setup_started, preferences } of old.friendsPreferences) {
      step.read()
      if (!carried.has(user_id)) { step.skip(NOT_CARRIED); continue }
      plan.friendsPreferences.push({
        userId: user_id,
        revision,
        ageMin: preferences.ageMin,
        ageMax: preferences.ageMax,
        radiusMiles: preferences.radiusMiles,
        goals: preferences.goals,
        searchLocationId: carriedLocation('friends', preferences.searchArea.resolvedLocationRef),
        setupStarted: setup_started,
        updatedAt: now,
      })
      step.written()
    }
  }
  {
    const step = report.step('public.dating_owner_aggregates', 'dating_profiles')
    for (const { user_id, profile_revision, search_revision, profile, search } of old.datingAggregates) {
      step.read()
      if (!carried.has(user_id)) { step.skip(NOT_CARRIED); continue }
      plan.datingProfiles.push({
        userId: user_id,
        revision: Math.max(profile_revision, search_revision),
        gender: profile.gender,
        sexuality: profile.sexuality,
        intent: profile.intent,
        style: profile.style,
        heightInches: profile.heightInches,
        showGender: profile.visibility.gender,
        showSexuality: profile.visibility.sexuality,
        showHeight: profile.visibility.height,
        clarifiedTargets: profile.clarifiedTargets,
        ...datingTargetColumns(profile),
        enabled: profile.enabled,
        ageMin: search?.ageMin ?? null,
        ageMax: search?.ageMax ?? null,
        radiusMiles: search?.radiusMiles ?? null,
        searchLocationId: carriedLocation('dating', search?.searchArea.resolvedLocationRef),
        updatedAt: now,
      })
      step.written()
    }
  }

  // The schedule.
  {
    const step = report.step('matching_private.scoring_settings', 'schedule_settings')
    for (const row of old.scoringSettings) {
      step.read()
      if (!carried.has(row.user_id)) { step.skip(NOT_CARRIED); continue }
      plan.scheduleSettings.push({ userId: row.user_id, revision: row.revision, timeZone: row.time_zone, showAvailability: row.show_availability })
      step.written()
    }
  }
  {
    const step = report.step('public.availability', 'availability_windows')
    const days = new Map<string, typeof old.availability>()
    for (const window of old.availability) {
      step.read()
      if (!carried.has(window.profile_id)) { step.skip(NOT_CARRIED); continue }
      const key = `${window.profile_id}\n${window.dow}`
      days.set(key, [...(days.get(key) ?? []), window])
    }
    const merged: Array<{ id: number, row: Row<typeof availabilityWindows> }> = []
    for (const windows of days.values()) {
      windows.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time))
      let current: { id: number, row: Row<typeof availabilityWindows> } | null = null
      for (const window of windows) {
        if (current && (window.start_time < current.row.endTime || window.start_time === current.row.startTime)) {
          if (window.end_time > current.row.endTime) current.row.endTime = window.end_time
          current.id = Math.min(current.id, window.id)
          if (window.created_at && window.created_at < (current.row.createdAt as Date)) current.row.createdAt = window.created_at
          step.skip('merged into a window it overlaps')
          continue
        }
        current = {
          id: window.id,
          row: { userId: window.profile_id, dayOfWeek: window.dow, startTime: window.start_time, endTime: window.end_time, createdAt: window.created_at ?? now },
        }
        merged.push(current)
      }
    }
    for (const { row } of merged.sort(byOldId)) {
      plan.availabilityWindows.push(row)
      step.written()
    }
  }

  // Connections, requests and conversations.
  const connectionModes = new Map<number, string>()
  {
    const step = report.step('public.connections', 'connections')
    for (const connection of old.connections) {
      step.read()
      if (!isCarried(connection.user_a, connection.user_b, connection.initiated_by)) { step.skip(NOT_CARRIED); continue }
      // Without `revoked_at`, two people who blocked and later unblocked each other would be connected again.
      const revokedAt = connection.blocked ? connection.first_block_at ?? now : connection.revoked ? now : null
      plan.connections.push({
        userA: connection.user_a!,
        userB: connection.user_b!,
        status: connection.status,
        initiatedBy: connection.initiated_by,
        mode: connection.mode,
        revokedAt,
        createdAt: connection.created_at ?? now,
        respondedAt: connection.responded_at,
      })
      if (connection.mode) connectionModes.set(connection.id, connection.mode)
      step.written()
    }
  }
  {
    const step = report.step('social_private.relationship_modes', 'connections.mode')
    for (const mode of old.relationshipModes) {
      step.read()
      if (mode.connection_id === null) step.skip('describes a connection that no longer exists')
      else if (!connectionModes.has(mode.connection_id)) step.skip('its connection is not carried over')
      else step.written()
    }
  }
  {
    const step = report.step('public.connection_request_log', 'sent_connection_requests')
    const since = now.getTime() - 24 * 60 * 60 * 1000
    for (const entry of old.requestLog) {
      step.read()
      if (entry.created_at.getTime() <= since) step.skip('older than 24 hours: no longer counts towards the allowance')
      else if (!carried.has(entry.initiated_by)) step.skip(NOT_CARRIED)
      else {
        plan.sentConnectionRequests.push({ userId: entry.initiated_by, createdAt: entry.created_at })
        step.written()
      }
    }
  }
  mapConversations(old, report, plan, carried)

  // Events.
  const carriedEvents = new Set<string>()
  {
    const step = report.step('public.listings', 'events')
    for (const listing of old.listings) {
      step.read()
      if (listing.listing_type !== 'event') step.skip(`a ${listing.listing_type}, not an event`)
      else if (listing.source !== 'sbengaged') step.skip(`from ${listing.source}, which nothing ingests any more`)
      else {
        const { latitude, longitude } = listing
        plan.events.push({
          id: listing.id,
          title: listing.title,
          description: listing.description,
          category: listing.category,
          startsAt: listing.starts_at,
          endsAt: listing.ends_at,
          locationName: listing.location_name,
          address: listing.address,
          city: listing.city,
          location: latitude !== null && longitude !== null ? { latitude, longitude } : null,
          imageUrl: listing.image_url,
          status: listing.status,
          source: listing.source,
          externalId: listing.external_id,
          sourceUrl: listing.source_url,
          lastSyncedAt: listing.last_synced_at,
          missedSyncCount: listing.missed_sync_count,
          detailsSyncedAt: listing.details_synced_at,
          createdAt: listing.created_at,
          updatedAt: listing.updated_at,
        })
        carriedEvents.add(listing.id)
        step.written()
      }
    }
  }
  {
    const step = report.step('ingestion_private.sbengaged_control', 'event_sources')
    const control = old.sbengagedControl
    if (control) {
      step.read()
      plan.eventSources.push({ source: 'sbengaged', cooldownUntil: control.cooldown_until && control.cooldown_until > now ? control.cooldown_until : null, updatedAt: control.updated_at })
      step.written()
    }
  }
  {
    const step = report.step('ingestion_private.sbengaged_photos', 'event_photo_lookups')
    for (const lookup of old.photoLookups) {
      step.read()
      if (!carriedEvents.has(lookup.listing_id)) { step.skip('its event is not carried over'); continue }
      plan.eventPhotoLookups.push({
        eventId: lookup.listing_id,
        nextAttemptAt: lookup.next_attempt_at,
        checkedAt: lookup.checked_at,
        outcome: lookup.outcome,
        attempts: lookup.attempts,
        failures: lookup.failures,
        lastHttpStatus: lookup.last_http_status,
      })
      step.written()
    }
  }
  {
    const step = report.step('public.ingestion_runs', 'ingestion_runs')
    for (const run of old.ingestionRuns) {
      step.read()
      if (run.source !== 'sbengaged') { step.skip(`from ${run.source}, which nothing ingests any more`); continue }
      plan.ingestionRuns.push({
        id: run.id,
        source: run.source,
        mode: run.mode,
        status: run.status,
        windowStartsAt: run.window_starts_at,
        windowEndsAt: run.window_ends_at,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        requestCount: run.request_count,
        fetchedCount: run.fetched_count,
        acceptedCount: run.accepted_count,
        skippedCount: run.skipped_count,
        upsertedCount: run.upserted_count,
        resetCount: run.reset_count,
        missedCount: run.missed_count,
        inactivatedCount: run.inactivated_count,
        deletedCount: run.deleted_count,
        errorSummary: run.error_summary,
      })
      step.written()
    }
  }

  // Push.
  {
    const step = report.step('public.push_devices', 'push_devices')
    for (const device of old.pushDevices) {
      step.read()
      if (!carried.has(device.user_id)) { step.skip(NOT_CARRIED); continue }
      plan.pushDevices.push({ token: device.token, userId: device.user_id, platform: device.platform, createdAt: device.created_at, lastSeenAt: device.last_seen_at })
      step.written()
    }
  }

  return { plan, expected, carried }
}

function profileRow(profile: OldProfile, userCreatedAt: Date): Row<typeof profiles> {
  const named = profile.has_account_profile
    ? { username: profile.ap_username!, displayName: profile.ap_display_name!, bio: profile.ap_bio, createdAt: profile.ap_created_at, updatedAt: profile.ap_updated_at }
    : { username: profile.username!, displayName: profile.display_name!, bio: profile.bio, createdAt: profile.created_at, updatedAt: profile.updated_at }
  return {
    userId: profile.id,
    username: named.username.trim(),
    displayName: named.displayName.trim(),
    bio: named.bio,
    birthdate: profile.birthdate,
    city: profile.location_city?.trim() || null,
    createdAt: named.createdAt ?? userCreatedAt,
    updatedAt: named.updatedAt ?? named.createdAt ?? userCreatedAt,
  }
}

/** Why the new checks on `profiles` would refuse the row, or null when they accept it. */
function profileProblem(row: Row<typeof profiles>) {
  if (length(row.username) < 1 || length(row.username) > 80) return 'the username is empty or longer than 80 characters'
  if (length(row.displayName) < 1 || length(row.displayName) > 120) return 'the name is empty or longer than 120 characters'
  if (row.bio && length(row.bio) > 1000) return 'the bio is longer than 1000 characters'
  if (row.city && length(row.city) > 120) return 'the city is longer than 120 characters'
  return null
}

interface SearchAreaPointer { userId: string, source: string, areaLabel: string | null }

/**
 * The new `origin` of a ref that the old rule (`location_private.usable`) still accepts for the
 * preferences that point at it, or null when it does not.
 */
function usableOrigin(ref: OldLocationRef, pointer: SearchAreaPointer, profile: OldProfile | undefined, masters: ReturnType<typeof accountMasters>, now: Date) {
  const label = pointer.source === 'home' ? profile?.location_city ?? null : pointer.areaLabel
  if (!ref.usable || ref.method === null || ref.actor_id !== ref.user_id || ref.source !== pointer.source || ref.area_label !== label) return null
  if (!(ref.issued_at! <= now && ref.expires_at! > now)) return null
  if (ref.method === 'selected-area') return pointer.source === 'temporary' ? ref.map_origin : null
  if (ref.method === 'device-reported') return pointer.source === 'temporary' && masters?.location === true ? 'device-assisted' : null
  // A geocoded area names a place of the catalogue that must still be enabled, verified, at the
  // ref's coordinates and under the ref's name.
  const placeHolds = ref.place_enabled === true && ref.place_verified_until! > now
    && ref.latitude === ref.place_latitude && ref.longitude === ref.place_longitude
    && (pointer.source !== 'temporary' || ref.area_label === ref.place_label)
    && (pointer.source !== 'home' || (profile?.city_key != null && (ref.place_alias_keys ?? []).includes(profile.city_key)))
  return placeHolds ? 'place-search' : null
}

function mapConversations(old: Snapshot, report: Report, plan: Plan, carried: Set<string>) {
  const participants = new Map<string, Map<string, number>>()
  for (const participant of old.participants) {
    const seats = participants.get(participant.conversation_id) ?? new Map<string, number>()
    seats.set(participant.user_id, participant.last_read_seq)
    participants.set(participant.conversation_id, seats)
  }
  const pairs = new Map<string, { userA: string, userB: string }>()
  {
    const step = report.step('public.conversations', 'conversations')
    for (const conversation of old.conversations) {
      step.read()
      if (conversation.kind !== 'direct') { step.skip('a group conversation'); continue }
      const [, first, second] = conversation.source_key.split(':')
      const [userA, userB] = [first!, second!].sort() as [string, string]
      if (!carried.has(userA) || !carried.has(userB)) { step.skip('one of its users is not carried over'); continue }
      const seats = participants.get(conversation.id)
      if (!seats?.has(userA) || !seats.has(userB)) { step.skip('one of its users has no participant row'); continue }
      plan.conversations.push({ id: conversation.id, userA, userB, lastSeq: conversation.last_seq, createdAt: conversation.created_at })
      pairs.set(conversation.id, { userA, userB })
      step.written()
    }
  }
  {
    const step = report.step('public.conversation_participants', 'conversation_participants')
    const lastSeq = new Map(plan.conversations.map(row => [row.id!, row.lastSeq!]))
    for (const participant of old.participants) {
      step.read()
      const pair = pairs.get(participant.conversation_id)
      if (!pair) { step.skip('its conversation is not carried over'); continue }
      if (participant.user_id !== pair.userA && participant.user_id !== pair.userB) { step.skip('not one of the two users of the conversation'); continue }
      plan.conversationParticipants.push({
        conversationId: participant.conversation_id,
        userId: participant.user_id,
        lastReadSeq: Math.min(participant.last_read_seq, lastSeq.get(participant.conversation_id)!),
      })
      step.written()
    }
  }
  {
    const step = report.step('public.messages', 'messages')
    // A request id is unique per sender in the new table; the later of two messages that share one gets a new id.
    const taken = new Set<string>()
    const requestIds = new Map<string, string>()
    const byAge = [...old.messages].sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.seq - b.seq || a.id.localeCompare(b.id))
    for (const message of byAge) {
      const key = `${message.sender_id}\n${message.client_request_id}`
      requestIds.set(message.id, taken.has(key) ? stableId('message-request', message.id) : message.client_request_id)
      taken.add(key)
    }
    for (const message of old.messages) {
      step.read()
      const pair = pairs.get(message.conversation_id)
      if (!pair) { step.skip('its conversation is not carried over'); continue }
      if (message.sender_id !== pair.userA && message.sender_id !== pair.userB) { step.skip('its sender is not one of the two users'); continue }
      plan.messages.push({
        id: message.id,
        conversationId: message.conversation_id,
        seq: message.seq,
        senderId: message.sender_id,
        body: message.body,
        clientRequestId: requestIds.get(message.id)!,
        createdAt: message.created_at,
      })
      step.written()
    }
  }
  {
    // Every accepted connection needs its conversation; the API opens one only on accepting.
    const step = report.step('public.connections (accepted)', 'conversations (opened)')
    const open = new Set(plan.conversations.map(row => `${row.userA}\n${row.userB}`))
    for (const connection of plan.connections) {
      if (connection.status !== 'accepted') continue
      step.read()
      if (open.has(`${connection.userA}\n${connection.userB}`)) { step.skip('has its conversation'); continue }
      const id = stableId('conversation', connection.userA, connection.userB)
      plan.conversations.push({ id, userA: connection.userA, userB: connection.userB, lastSeq: 0, createdAt: connection.respondedAt ?? connection.createdAt })
      plan.conversationParticipants.push({ conversationId: id, userId: connection.userA, lastReadSeq: 0 }, { conversationId: id, userId: connection.userB, lastReadSeq: 0 })
      step.written()
    }
  }
}
