import { and, eq, sql, type SQL } from 'drizzle-orm'
import { USAGE_SERIES_DAYS, type MyUsage, type UsageSummary, type UsageUser } from '../../../shared/usage.js'
import type { Deps } from '../context.js'
import { conversationParticipants, messages } from '../conversations/schema.js'
import type { Queryable } from '../db/index.js'
import { forbidden, notFound } from '../http/errors.js'
import { photos } from '../photos/schema.js'
import { profiles } from '../profile/schema.js'
import type { StoredObject } from '../storage/storage.js'
import { usageDays, usagePresence } from './schema.js'

// The app sends a heartbeat every 30 seconds while it is open and visible. Every time here is on
// the database's clock, so the numbers agree whichever instance took the request, and days are UTC.

// A beat sooner than this after the last one is ignored.
const SHORTEST_GAP_SECONDS = 10
// A gap up to this long was spent in the app and is credited in full.
const LONGEST_GAP_SECONDS = 65
// A longer gap means the app was closed in between; the beat that ends it is credited as this.
const RETURN_SECONDS = 15
const SECONDS_IN_A_DAY = 86_400
// How long after their last beat a user still counts as online.
const ONLINE_SECONDS = 120

const today = sql<string>`(now() at time zone 'utc')::date`
const online = sql`${usagePresence.lastBeat} >= now() - make_interval(secs => ${ONLINE_SECONDS})`

/** The days an activity series covers, as a relation `days(day)`. */
const seriesDays = sql`(select ${today} - step as day from generate_series(0, ${USAGE_SERIES_DAYS - 1}::int) as step) as days`

const sentBy = (user: SQL) => sql`(select count(*) from ${messages} where ${messages.senderId} = ${user})`

/** Messages in the user's conversations that someone else sent. */
const receivedBy = (user: SQL) => sql`(
  select count(*) from ${conversationParticipants}
  join ${messages} on ${messages.conversationId} = ${conversationParticipants.conversationId}
  where ${conversationParticipants.userId} = ${user} and ${messages.senderId} <> ${user})`

/** An instant as the API writes it, from the form Postgres gives one inside JSON. */
const instant = (value: string) => new Date(value).toISOString()

/**
 * Notes that the user's app is open, and credits the time since their last beat to today. One
 * statement: the lock on the user's presence row makes two beats sent together count once.
 */
export async function recordHeartbeat(db: Queryable, userId: string) {
  await db.execute(sql`
    with previous as (
      select floor(extract(epoch from now() - ${usagePresence.lastBeat}))::int as gap
      from ${usagePresence} where ${usagePresence.userId} = ${userId}
    ), beat as (
      insert into ${usagePresence} (user_id, last_beat) values (${userId}, now())
      on conflict (user_id) do update set last_beat = excluded.last_beat
        where ${usagePresence.lastBeat} <= now() - make_interval(secs => ${SHORTEST_GAP_SECONDS})
      returning 1
    )
    insert into ${usageDays} (user_id, day, seconds)
    select ${userId}::uuid, ${today},
      coalesce((select case when gap <= ${LONGEST_GAP_SECONDS}::int then gap else ${RETURN_SECONDS}::int end from previous), 0)
    from beat
    on conflict (user_id, day) do update set seconds = least(${SECONDS_IN_A_DAY}::int, ${usageDays.seconds} + excluded.seconds)
  `)
}

/** Counts one profile the user opened today. */
export async function recordProfileOpen(db: Queryable, userId: string) {
  await db.insert(usageDays).values({ userId, day: today, profileOpens: 1 })
    .onConflictDoUpdate({ target: [usageDays.userId, usageDays.day], set: { profileOpens: sql`${usageDays.profileOpens} + 1` } })
}

/** Totals over everyone. Nothing in the answer describes one person. */
export async function getUsageSummary(db: Queryable): Promise<UsageSummary> {
  const { rows } = await db.execute<{ summary: UsageSummary }>(sql`
    with recent as (
      select ${usageDays.userId} as user_id, ${usageDays.day} as day, ${usageDays.seconds} as seconds, ${usageDays.profileOpens} as profile_opens
      from ${usageDays} where ${usageDays.day} > ${today} - ${USAGE_SERIES_DAYS}::int
    ), ever as (
      select coalesce(sum(${usageDays.seconds}), 0) / 60 as minutes, coalesce(sum(${usageDays.profileOpens}), 0) as profile_opens from ${usageDays}
    ), sent as (
      select count(*) as total,
        count(*) filter (where ${messages.createdAt} >= now() - interval '24 hours') as last_day,
        count(*) filter (where ${messages.createdAt} >= now() - interval '7 days') as last_week
      from ${messages}
    )
    select json_build_object(
      'generatedAt', now(),
      'totalUsers', (select count(*) from ${profiles}),
      'onlineNow', (select count(*) from ${usagePresence} where ${online}),
      'activeToday', (select count(*) from recent where seconds > 0 and day = ${today}),
      'active7d', (select count(distinct user_id) from recent where seconds > 0 and day > ${today} - 7),
      'active30d', (select count(distinct user_id) from recent where seconds > 0),
      'minutesTotal', ever.minutes,
      'profileOpensTotal', ever.profile_opens,
      'messagesTotal', sent.total,
      'messages24h', sent.last_day,
      'messages7d', sent.last_week,
      'series', (
        select json_agg(json_build_object(
          'day', days.day,
          'activeUsers', (select count(*) from recent where recent.day = days.day and recent.seconds > 0),
          'minutes', (select coalesce(sum(recent.seconds), 0) / 60 from recent where recent.day = days.day),
          'profileOpens', (select coalesce(sum(recent.profile_opens), 0) from recent where recent.day = days.day)
        ) order by days.day)
        from ${seriesDays}
      )
    ) as summary
    from ever, sent
  `)
  const { summary } = rows[0]!
  return { ...summary, generatedAt: instant(summary.generatedAt) }
}

/** The user's own activity. */
export async function getMyUsage(db: Queryable, userId: string): Promise<MyUsage> {
  const user = sql`${userId}::uuid`
  const { rows } = await db.execute<{ usage: MyUsage }>(sql`
    with mine as (
      select ${usageDays.day} as day, ${usageDays.seconds} as seconds, ${usageDays.profileOpens} as profile_opens
      from ${usageDays} where ${usageDays.userId} = ${user}
    )
    select json_build_object(
      'minutesUsed', (select coalesce(sum(seconds), 0) / 60 from mine),
      'daysActive', (select count(*) from mine where seconds > 0),
      'profileOpens', (select coalesce(sum(profile_opens), 0) from mine),
      'messagesSent', ${sentBy(user)},
      'messagesReceived', ${receivedBy(user)},
      'lastSeenAt', (select ${usagePresence.lastBeat} from ${usagePresence} where ${usagePresence.userId} = ${user}),
      'series', (
        select json_agg(json_build_object(
          'day', days.day,
          'minutes', coalesce(mine.seconds, 0) / 60,
          'profileOpens', coalesce(mine.profile_opens, 0)
        ) order by days.day)
        from ${seriesDays} left join mine on mine.day = days.day
      )
    ) as usage
  `)
  const { usage } = rows[0]!
  return { ...usage, lastSeenAt: usage.lastSeenAt && instant(usage.lastSeenAt) }
}

/** Only the users the server's settings name may see other people's activity. */
function requireAdmin(env: Deps['env'], userId: string) {
  if (!env.DASHBOARD_ADMIN_USER_IDS.includes(userId)) throw forbidden('not_admin', 'This account does not have dashboard access.')
}

/**
 * For an admin: up to `limit` people who have a profile, in id order, starting after the id
 * `after`, each with their activity.
 */
export async function listUsageUsers({ env, db }: Pick<Deps, 'env' | 'db'>, viewerId: string, after: string | null, limit: number): Promise<UsageUser[]> {
  requireAdmin(env, viewerId)
  const user = sql`${profiles.userId}`
  const { rows } = await db.execute<{ person: UsageUser }>(sql`
    select json_build_object(
      'id', ${user},
      'username', ${profiles.username},
      'displayName', ${profiles.displayName},
      'joinedAt', ${profiles.createdAt},
      'lastSeenAt', ${usagePresence.lastBeat},
      'online', coalesce(${online}, false),
      'minutesUsed', (select coalesce(sum(${usageDays.seconds}), 0) / 60 from ${usageDays} where ${usageDays.userId} = ${user}),
      'daysActive', (select count(*) from ${usageDays} where ${usageDays.userId} = ${user} and ${usageDays.seconds} > 0),
      'profileOpens', (select coalesce(sum(${usageDays.profileOpens}), 0) from ${usageDays} where ${usageDays.userId} = ${user}),
      'messagesSent', ${sentBy(user)},
      'messagesReceived', ${receivedBy(user)},
      'hasPhoto', exists (select 1 from ${photos} where ${photos.userId} = ${user} and ${photos.position} = 1)
    ) as person
    from ${profiles}
    left join ${usagePresence} on ${usagePresence.userId} = ${user}
    where ${after === null ? sql`true` : sql`${user} > ${after}::uuid`}
    order by ${user}
    limit ${limit}
  `)
  return rows.map(({ person }) => ({ ...person, joinedAt: instant(person.joinedAt), lastSeenAt: person.lastSeenAt && instant(person.lastSeenAt) }))
}

/** For an admin: a person's primary photo as it is stored. 404 when they have none. */
export async function getUsageUserPhoto({ env, db, storage }: Pick<Deps, 'env' | 'db' | 'storage'>, viewerId: string, userId: string): Promise<StoredObject> {
  requireAdmin(env, viewerId)
  const [photo] = await db.select({ objectKey: photos.objectKey }).from(photos).where(and(eq(photos.userId, userId), eq(photos.position, 1)))
  const stored = photo ? await storage.get(photo.objectKey) : null
  if (!stored) throw notFound()
  return stored
}
