import { and, eq, isNotNull } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { connections } from '../../src/connections/schema.js'
import { conversationParticipants, conversations } from '../../src/conversations/schema.js'
import { dispatch } from '../../src/push/dispatcher.js'
import { pushJobs } from '../../src/push/jobs.js'
import { notifyUser } from '../../src/push/outbox.js'
import { pushDevices, pushOutbox } from '../../src/push/schema.js'
import type { PushMessage, PushSender, SendResult } from '../../src/push/sender.js'
import { acceptConnection, requestConnection } from '../../src/rules/connections.js'
import { createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const SENT: SendResult = { outcome: 'sent' }
const GONE: SendResult = { outcome: 'unregistered' }
const BUSY: SendResult = { outcome: 'retry', reason: 'FCM answered HTTP 503 UNAVAILABLE' }
const NOTHING = { sent: 0, dropped: 0, retried: 0, removedDevices: 0, failures: [] }
const MESSAGE: PushMessage = { kind: 'message', title: 'New message', body: 'Open Pebble to read it.' }

/**
 * A push service that records what it is handed. It takes everything unless `answers` says
 * otherwise for a device; an `Error` there is a service that cannot be reached.
 */
function fakeSender(answers: Record<string, SendResult | Error> = {}, onSend: () => void | Promise<void> = () => {}) {
  const sent: { token: string, message: PushMessage }[] = []
  const sender: PushSender = {
    async send(token, message) {
      sent.push({ token, message })
      await onSend()
      const answer = answers[token] ?? SENT
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { sender, sent, answers }
}

const outbox = () => h.db.select().from(pushOutbox).orderBy(pushOutbox.id)
const devicesOf = async (user: TestUser) => (await h.db.select().from(pushDevices).where(eq(pushDevices.userId, user.id))).map(device => device.token)
const secondsFromNow = (date: Date | null) => (date!.getTime() - Date.now()) / 1000
const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000)
/** Ends the wait of every notification that is being held back or held by an instance. */
const letTimePass = () => h.db.update(pushOutbox).set({ claimedUntil: ago(1) }).where(isNotNull(pushOutbox.claimedUntil))

/** A chat in which `from` has written to `to`, who has a device and has not read it. */
async function unreadChat() {
  const [to, from] = [await f.onboarded(), await f.onboarded()]
  const token = await f.device(to)
  const conversationId = await f.conversation(to, from, [{ from, body: 'Coffee tomorrow?' }])
  expect(await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId })).toBe(true)
  return { to, from, token, conversationId }
}

const request = (actor: TestUser, target: TestUser) =>
  h.db.transaction(tx => requestConnection(h.deps, tx, { actorId: actor.id, targetId: target.id, mode: 'friends' }))
const accept = (actor: TestUser, other: TestUser) =>
  h.db.transaction(tx => acceptConnection(h.deps, tx, { actorId: actor.id, otherId: other.id }))

/** `from` has asked to connect with `to`, who has a device. */
async function incomingRequest() {
  const [to, from] = [await f.friend(), await f.friend()]
  const token = await f.device(to)
  expect(await request(from, to)).toMatchObject({ status: 'sent' })
  return { to, from, token }
}

/** `to` asked to connect with `by`, who has accepted; `to` has a device. */
async function acceptedRequest() {
  const [to, by] = [await f.friend(), await f.friend()]
  const token = await f.device(to)
  await request(to, by)
  expect(await accept(by, to)).toMatchObject({ status: 'connected' })
  return { to, by, token }
}

describe('a round of the dispatcher', () => {
  it('sends a waiting notification to every device of its user and marks it sent', async () => {
    const { to, token } = await unreadChat()
    const tablet = await f.device(to)
    const push = fakeSender()

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })

    expect(push.sent).toHaveLength(2)
    expect(push.sent).toEqual(expect.arrayContaining([{ token, message: MESSAGE }, { token: tablet, message: MESSAGE }]))
    const [row] = await outbox()
    expect(row).toMatchObject({ userId: to.id, kind: 'message', attempts: 1, claimedUntil: null })
    expect(secondsFromNow(row!.sentAt)).toBeGreaterThan(-60)
  })

  it('sends a notification once', async () => {
    await unreadChat()
    const push = fakeSender()
    await dispatch(h.db, push.sender)

    expect(await dispatch(h.db, push.sender)).toEqual(NOTHING)

    expect(push.sent).toHaveLength(1)
  })

  it('tells of a request and of its acceptance without naming anyone', async () => {
    const [asker, asked] = [await f.friend(), await f.friend()]
    const [askersPhone, askedsPhone] = [await f.device(asker), await f.device(asked)]
    const push = fakeSender()

    await request(asker, asked)
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })
    await accept(asked, asker)
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })

    expect(push.sent).toEqual([
      { token: askedsPhone, message: { kind: 'connection_request', title: 'New connection request', body: 'Someone would like to connect.' } },
      { token: askersPhone, message: { kind: 'connection_accepted', title: 'Request accepted', body: 'Someone accepted your connection request.' } },
    ])
  })

  it('sends the oldest first', async () => {
    const first = await unreadChat()
    const second = await unreadChat()
    const push = fakeSender()

    await dispatch(h.db, push.sender)

    expect(push.sent.map(sent => sent.token)).toEqual([first.token, second.token])
  })

  it('takes no further notification once its time is up', async () => {
    const first = await unreadChat()
    await unreadChat()
    await unreadChat()
    let now = 1_000_000
    const push = fakeSender({}, () => { now += 50_000 })

    expect(await dispatch(h.db, push.sender, () => now)).toEqual({ ...NOTHING, sent: 1 })

    expect(push.sent.map(sent => sent.token)).toEqual([first.token])
    expect((await outbox()).map(row => [row.attempts, row.sentAt === null, row.claimedUntil])).toEqual([[1, false, null], [0, true, null], [0, true, null]])
  })
})

describe('without a push service', () => {
  it('a round sends nothing and keeps what is queued', async () => {
    await unreadChat()

    expect(await dispatch(h.db, null)).toEqual(NOTHING)

    expect(await outbox()).toMatchObject([{ attempts: 0, claimedUntil: null, sentAt: null }])
  })

  it('the scheduled job runs every minute and does no harm', async () => {
    await unreadChat()
    const [job, ...others] = pushJobs(h.deps).scheduled!
    expect(others).toEqual([])
    expect(job).toMatchObject({ name: 'push-dispatch', cron: '* * * * *' })

    await job!.run()

    expect(await outbox()).toMatchObject([{ attempts: 0, sentAt: null }])
  })

  it('a service account that is no key file stops the server from starting, without being repeated', () => {
    const start = () => pushJobs({ ...h.deps, env: { ...h.env, FCM_SERVICE_ACCOUNT_JSON: '{"project_id":"pebble","secret":"hunter2"}' } })
    expect(start).toThrow(/^FCM_SERVICE_ACCOUNT_JSON must be the key file of a Firebase service account/)
    expect(start).not.toThrow(/hunter2/)
  })
})

describe('two instances at once', () => {
  it('send each notification once', async () => {
    const chats = []
    for (let count = 0; count < 12; count++) chats.push(await unreadChat())
    const pause = () => new Promise<void>(resolve => { setTimeout(resolve, 3) })
    const [one, other] = [fakeSender({}, pause), fakeSender({}, pause)]

    const results = await Promise.all([dispatch(h.db, one.sender), dispatch(h.db, other.sender)])

    expect(results[0].sent + results[1].sent).toBe(12)
    expect([...one.sent, ...other.sent].map(sent => sent.token).sort()).toEqual(chats.map(chat => chat.token).sort())
    expect((await outbox()).every(row => row.attempts === 1 && row.sentAt !== null)).toBe(true)
  })

  it('leave alone what the other is still sending, until its time is up', async () => {
    const { token } = await unreadChat()
    await h.db.update(pushOutbox).set({ attempts: 1, claimedUntil: new Date(Date.now() + 60_000) })
    const push = fakeSender()

    expect(await dispatch(h.db, push.sender)).toEqual(NOTHING)
    expect(push.sent).toEqual([])

    await letTimePass()
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })
    expect(push.sent.map(sent => sent.token)).toEqual([token])
    expect(await outbox()).toMatchObject([{ attempts: 2 }])
  })

  it('settle nothing that the other has taken over since', async () => {
    const { token } = await unreadChat()
    // While an instance waits for the push service its claim runs out, and the other takes the notification.
    const takenOver = { attempts: 2, claimedUntil: new Date(Date.now() + 600_000) }
    for (const answer of [SENT, BUSY, GONE]) {
      await h.db.update(pushOutbox).set({ attempts: 0, claimedUntil: null })
      const slow = fakeSender({ [token]: answer }, async () => { await h.db.update(pushOutbox).set(takenOver) })

      await dispatch(h.db, slow.sender)

      expect(slow.sent).toHaveLength(1)
      expect(await outbox()).toMatchObject([{ ...takenOver, sentAt: null }])
    }
  })

  it('claims a notification for two minutes', async () => {
    const { token } = await unreadChat()
    let held: Date | null = null
    const push = fakeSender({}, async () => { held = (await outbox())[0]!.claimedUntil })

    await dispatch(h.db, push.sender)

    expect(push.sent.map(sent => sent.token)).toEqual([token])
    expect(secondsFromNow(held)).toBeGreaterThan(110)
    expect(secondsFromNow(held)).toBeLessThan(125)
  })
})

describe('when the push service cannot take a notification', () => {
  it('tries again later, waiting twice as long after each failure, and gives up after the fifth', async () => {
    const { token } = await unreadChat()
    const push = fakeSender({ [token]: BUSY })

    for (const [attempt, wait] of [[1, 60], [2, 120], [3, 240], [4, 480]] as const) {
      expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, retried: 1, failures: ['FCM answered HTTP 503 UNAVAILABLE'] })
      const [row] = await outbox()
      expect(row).toMatchObject({ attempts: attempt, sentAt: null })
      expect(secondsFromNow(row!.claimedUntil)).toBeGreaterThan(wait - 10)
      expect(secondsFromNow(row!.claimedUntil)).toBeLessThan(wait + 5)

      expect(await dispatch(h.db, push.sender)).toEqual(NOTHING)
      expect(push.sent).toHaveLength(attempt)
      await letTimePass()
    }

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, dropped: 1, failures: ['FCM answered HTTP 503 UNAVAILABLE'] })
    expect(push.sent).toHaveLength(5)
    expect(await outbox()).toEqual([])
  })

  it('goes on with the next notification', async () => {
    const first = await unreadChat()
    const second = await unreadChat()
    const push = fakeSender({ [first.token]: BUSY })

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1, retried: 1, failures: [BUSY.reason] })

    expect(push.sent.map(sent => sent.token)).toEqual([first.token, second.token])
  })

  it('counts a notification as sent once one device took it', async () => {
    const { to, token } = await unreadChat()
    const tablet = await f.device(to)
    const push = fakeSender({ [token]: BUSY })

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1, failures: [BUSY.reason] })

    expect(push.sent.map(sent => sent.token).sort()).toEqual([token, tablet].sort())
    expect((await outbox())[0]!.sentAt).not.toBeNull()
  })

  it('ends the round when the service cannot be reached, and tries that notification again later', async () => {
    const first = await unreadChat()
    const second = await unreadChat()
    const push = fakeSender({ [first.token]: new Error('fetch failed') })

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, retried: 1, failures: ['fetch failed'] })

    expect(push.sent.map(sent => sent.token)).toEqual([first.token])
    const [tried, untouched] = await outbox()
    expect(tried).toMatchObject({ attempts: 1, sentAt: null })
    expect(secondsFromNow(tried!.claimedUntil)).toBeGreaterThan(50)
    expect(untouched).toMatchObject({ attempts: 0, sentAt: null, claimedUntil: null })

    push.answers[first.token] = SENT
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })
    expect(push.sent.map(sent => sent.token)).toEqual([first.token, second.token])
    await letTimePass()
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })
    expect(push.sent.map(sent => sent.token)).toEqual([first.token, second.token, first.token])
  })
})

describe('a device the push service no longer knows', () => {
  it('is forgotten, and the notification goes to the others', async () => {
    const { to, token } = await unreadChat()
    const tablet = await f.device(to)
    const push = fakeSender({ [token]: GONE })

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1, removedDevices: 1 })

    expect(await devicesOf(to)).toEqual([tablet])
    expect((await outbox())[0]!.sentAt).not.toBeNull()
  })

  it('takes the notification with it when it was the last one', async () => {
    const { to, token } = await unreadChat()
    const push = fakeSender({ [token]: GONE })

    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, dropped: 1, removedDevices: 1 })

    expect(await devicesOf(to)).toEqual([])
    expect(await outbox()).toEqual([])
  })

  it('is kept while the service only asks for another try', async () => {
    const { to, token } = await unreadChat()
    const push = fakeSender({ [token]: BUSY })

    await dispatch(h.db, push.sender)

    expect(await devicesOf(to)).toEqual([token])
  })
})

describe('a notification that has lost its point is deleted unsent', () => {
  async function expectDropped() {
    const push = fakeSender()
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, dropped: 1 })
    expect(push.sent).toEqual([])
    expect(await outbox()).toEqual([])
  }

  it('when the user has removed their devices', async () => {
    const { to } = await unreadChat()
    await h.db.delete(pushDevices).where(eq(pushDevices.userId, to.id))
    await expectDropped()
  })

  it('when the user has read the message, on any screen', async () => {
    const { to, conversationId } = await unreadChat()
    await h.db.update(conversationParticipants).set({ lastReadSeq: 1 })
      .where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, to.id)))
    await expectDropped()
  })

  it('when the only messages the user has not read are their own', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    const conversationId = await f.conversation(to, from, [{ from, body: 'Coffee tomorrow?' }, { from: to, body: 'Yes, at ten.' }])
    await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId })
    await h.db.update(conversationParticipants).set({ lastReadSeq: 1 }).where(eq(conversationParticipants.userId, to.id))
    await expectDropped()
  })

  it('when the user has blocked the sender since', async () => {
    const { to, from } = await unreadChat()
    await f.block(to, from)
    await expectDropped()
  })

  it('when the sender has blocked the user since', async () => {
    const { to, from } = await unreadChat()
    await f.block(from, to)
    await expectDropped()
  })

  it('when the two have disconnected since', async () => {
    await unreadChat()
    await h.db.delete(connections)
    await expectDropped()
  })

  it('when its chat is gone', async () => {
    const { conversationId } = await unreadChat()
    await h.db.delete(conversations).where(eq(conversations.id, conversationId))
    await expectDropped()
  })

  it('when it names no chat at all', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    await f.device(to)
    await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId: 'not-a-conversation' })
    await expectDropped()
  })

  it('when the request has been withdrawn', async () => {
    await incomingRequest()
    await h.db.delete(connections)
    await expectDropped()
  })

  it('when the user has blocked the one who asked', async () => {
    const { to, from } = await incomingRequest()
    await f.block(to, from)
    await expectDropped()
  })

  it('when the request has been withdrawn, even if an older one still waits', async () => {
    const { to } = await incomingRequest()
    await h.db.delete(connections)
    const earlier = await f.request(await f.friend(), to)
    await h.db.update(connections).set({ createdAt: ago(1) }).where(eq(connections.id, earlier.id))
    await expectDropped()
  })

  it('when the one who accepted has blocked the user since', async () => {
    const { to, by } = await acceptedRequest()
    await f.block(by, to)
    await expectDropped()
  })

  it('when the one who accepted is gone, even if the user has older connections', async () => {
    const { to } = await acceptedRequest()
    await h.db.delete(connections)
    await f.connect(to, await f.friend())
    await h.db.update(connections).set({ respondedAt: ago(1) })
    await expectDropped()
  })

  it('when the user has switched notifications off', async () => {
    const { to } = await unreadChat()
    await f.saveSettings(to, { notifications: false })
    await expectDropped()
  })

  it('when the user has switched notifications off, whatever it is about', async () => {
    const { to } = await incomingRequest()
    await f.saveSettings(to, { notifications: false })
    await expectDropped()
  })

  it('when messages are disabled after enqueue', async () => {
    const { to } = await unreadChat()
    await f.saveSettings(to, { notifications: true, messages: false, matches: true })
    await expectDropped()
  })

  it('when matches are disabled after enqueue', async () => {
    const { to } = await incomingRequest()
    await f.saveSettings(to, { notifications: true, messages: true, matches: false })
    await expectDropped()
  })

  it('when the user is banned', async () => {
    const { to } = await unreadChat()
    await f.ban(to)
    await expectDropped()
  })
})

describe('a notification that still has a point is sent', () => {
  async function expectSent(token: string) {
    const push = fakeSender()
    expect(await dispatch(h.db, push.sender)).toEqual({ ...NOTHING, sent: 1 })
    expect(push.sent.map(sent => sent.token)).toEqual([token])
  }

  it('for messages even when match alerts are disabled', async () => {
    const { to, token } = await unreadChat()
    await f.saveSettings(to, { notifications: true, messages: true, matches: false })
    await expectSent(token)
  })

  it('when the user has read older messages but not the newest', async () => {
    const [to, from] = [await f.onboarded(), await f.onboarded()]
    const token = await f.device(to)
    const conversationId = await f.conversation(to, from, [{ from, body: 'Coffee tomorrow?' }, { from: to, body: 'Yes, at ten.' }, { from, body: 'See you there.' }])
    await notifyUser(h.db, to.id, from.id, { kind: 'message', conversationId })
    await h.db.update(conversationParticipants).set({ lastReadSeq: 2 }).where(eq(conversationParticipants.userId, to.id))
    await expectSent(token)
  })

  it('when one request was withdrawn and a later one waits', async () => {
    const { to, token } = await incomingRequest()
    await h.db.delete(connections)
    expect(await request(await f.friend(), to)).toMatchObject({ status: 'sent' })
    await expectSent(token)
  })

  it('when a ban is over', async () => {
    const { to, token } = await unreadChat()
    await f.ban(to, ago(1))
    await expectSent(token)
  })
})

describe('old notifications', () => {
  it('are deleted three days after they were queued, sent or not', async () => {
    const user = await f.onboarded()
    const token = await f.device(user)
    await h.db.insert(pushOutbox).values([
      { userId: user.id, kind: 'connection_request', createdAt: ago(73) },
      { userId: user.id, kind: 'connection_accepted', createdAt: ago(73), attempts: 1, sentAt: ago(73) },
      { userId: user.id, kind: 'message', ref: crypto.randomUUID(), createdAt: ago(71), attempts: 1, sentAt: ago(71) },
    ])
    const push = fakeSender()

    expect(await dispatch(h.db, push.sender)).toEqual(NOTHING)

    expect(push.sent).toEqual([])
    expect(await outbox()).toMatchObject([{ kind: 'message' }])
    expect(await devicesOf(user)).toEqual([token])
  })

  it('are deleted without a push service too', async () => {
    const user = await f.onboarded()
    await h.db.insert(pushOutbox).values([{ userId: user.id, kind: 'connection_request', createdAt: ago(73) }, { userId: user.id, kind: 'connection_accepted', createdAt: ago(71) }])

    await dispatch(h.db, null)

    expect(await outbox()).toMatchObject([{ kind: 'connection_accepted' }])
  })

  it('are deleted when their fifth attempt was never finished', async () => {
    const user = await f.onboarded()
    await f.device(user)
    await h.db.insert(pushOutbox).values([
      { userId: user.id, kind: 'connection_request', attempts: 5, claimedUntil: ago(1) },
      { userId: user.id, kind: 'connection_accepted', attempts: 5, claimedUntil: new Date(Date.now() + 60_000) },
    ])
    const push = fakeSender()

    expect(await dispatch(h.db, push.sender)).toEqual(NOTHING)

    expect(push.sent).toEqual([])
    expect(await outbox()).toMatchObject([{ kind: 'connection_accepted', attempts: 5 }])
  })
})
