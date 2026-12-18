import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { ProfileCustomizationSchema } from '../../shared/profile-customization.js'
import { ProfileDetailsSchema } from '../../shared/profile-details.js'
import { ProfileViewSchema } from '../../shared/profile.js'
import { usernameRuleMessage } from '../../shared/username.js'
import { createApp } from '../src/app.js'
import { gardenWallets } from '../src/garden/schema.js'
import { photos } from '../src/photos/schema.js'
import { profileCustomizations, profileDetails, profileInterests, profiles } from '../src/profile/schema.js'
import { profileViews } from '../src/profile/service.js'
import { CAMPUS, createFixtures, milesNorth, turns, type TestUser } from './fixtures.js'
import { createHarness } from './harness.js'

const h = createHarness()
const f = createFixtures(h)

// The same app, with the events it publishes written down instead of sent.
const published: string[][] = []
const recording = createApp({ ...h.deps, realtime: { publish: async (_db, userIds) => { published.push([...userIds].sort()) } } })
beforeEach(() => { published.length = 0 })

const put = (user: TestUser, path: string, body: unknown) => h.request('PUT', path, { token: user.token, body })
const get = (user: TestUser, path: string) => h.request('GET', path, { token: user.token })

describe('PUT /api/profile', () => {
  const save = (user: TestUser, body: Record<string, unknown>) => put(user, '/api/profile', body)
  const stored = async (user: TestUser) => (await get(user, '/api/account')).body.profile
  const interestRows = (user: TestUser) => h.db.select().from(profileInterests).where(eq(profileInterests.userId, user.id)).orderBy(asc(profileInterests.id))
  const whole = (user: TestUser, changes: Record<string, unknown> = {}) =>
    ({ username: `user${user.id.slice(0, 8)}`, displayName: 'Sam', bio: 'Hello.', city: 'Stony Brook', interests: ['Coffee'], ...changes })

  it('saves the whole profile and answers with what it stored', async () => {
    const user = await f.onboarded({ birthdate: turns(25) })
    const saved = await save(user, { username: 'New.Name', displayName: '  Sam Lee ', bio: 'Climbing, mostly.', city: ' Port Jefferson ', interests: ['Music', ' Bouldering '] })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({ username: 'new.name', displayName: 'Sam Lee', bio: 'Climbing, mostly.', birthdate: turns(25), city: 'Port Jefferson', interests: ['Music', 'Bouldering'] })
    expect(await stored(user)).toEqual(saved.body)
  })

  it('keeps the interests that stay as they are, deletes the others and adds new ones after them', async () => {
    const user = await f.onboarded({ interests: ['Coffee', 'Music', 'Art'] })
    const before = await interestRows(user)
    const saved = await save(user, whole(user, { interests: ['Chess', 'Art', 'Coffee', 'Food'] }))
    expect(saved.body.interests).toEqual(['Coffee', 'Art', 'Chess', 'Food'])
    const after = await interestRows(user)
    expect(after.slice(0, 2)).toEqual([before[0], before[2]])
    expect((await save(user, whole(user, { interests: [] }))).body.interests).toEqual([])
    expect(await interestRows(user)).toEqual([])
  })

  it('saves an empty bio or city as none', async () => {
    const user = await f.onboarded()
    const saved = await save(user, whole(user, { bio: '', city: '   ' }))
    expect(saved.body).toMatchObject({ bio: null, city: null })
    expect((await save(user, whole(user, { bio: null, city: null }))).body).toMatchObject({ bio: null, city: null })
  })

  it('keeps an older username that is sent back unchanged and holds a changed one to the rule', async () => {
    const user = await h.user()
    await h.db.insert(profiles).values({ userId: user.id, username: 'Early Bird', displayName: 'Early', birthdate: turns(30) })
    expect((await save(user, whole(user, { username: 'Early Bird' }))).body.username).toBe('Early Bird')
    for (const username of ['Early Birdie', 'eb', 'e'.repeat(31), 'early-bird']) {
      const refused = await save(user, whole(user, { username }))
      expect(refused.status).toBe(400)
      expect(refused.body.error).toEqual({ code: 'invalid_username', message: usernameRuleMessage })
    }
    expect((await stored(user)).username).toBe('Early Bird')
    expect((await save(user, whole(user, { username: 'EARLY.bird' }))).body.username).toBe('early.bird')
  })

  it('refuses a username someone else has, whatever its case, and lets a user respell their own', async () => {
    const [user, other] = [await f.onboarded(), await h.user()]
    await h.db.insert(profiles).values({ userId: other.id, username: 'Taken.Name', displayName: 'Other', birthdate: turns(30) })
    const refused = await save(user, whole(user, { username: 'taken.name', displayName: 'Changed' }))
    expect(refused.status).toBe(409)
    expect(refused.body.error).toEqual({ code: 'username_taken', message: 'That username is taken. Choose another.' })
    expect((await stored(user)).displayName).not.toBe('Changed')
    expect((await save(other, whole(other, { username: 'taken.name' }))).body.username).toBe('taken.name')
  })

  it('refuses more than five interests, more than two of the user’s own, repeats and blanks', async () => {
    const user = await f.onboarded()
    const refusals = [
      ['Coffee', 'Art', 'Music', 'Outdoors', 'Food', 'Gaming'],
      ['Coffee', 'Chess', 'Go', 'Checkers'],
      ['Coffee', ' Coffee '],
      ['Coffee', '   '],
      ['x'.repeat(121)],
      ['coffee', 'art', 'music'],
    ]
    for (const interests of refusals) {
      const refused = await save(user, whole(user, { interests }))
      expect([interests, refused.status, refused.body.error.code]).toEqual([interests, 400, 'invalid_request'])
    }
    expect((await stored(user)).interests).toEqual(['Coffee'])
    expect((await save(user, whole(user, { interests: ['Coffee', 'Art', 'Music', 'Chess', 'x'.repeat(120)] }))).status).toBe(200)
  })

  it('refuses fields that are too long, blank, unknown or not storable', async () => {
    const user = await f.onboarded()
    const bodies = [
      whole(user, { bio: 'x'.repeat(1001) }), whole(user, { city: 'x'.repeat(121) }), whole(user, { displayName: ' ' }), whole(user, { displayName: 'x'.repeat(121) }),
      whole(user, { birthdate: turns(40) }), whole(user, { bio: 'nul\u0000' }), whole(user, { city: 'half \ud83d' }), whole(user, { interests: 'Coffee' }),
      { username: 'sam', displayName: 'Sam' },
    ]
    for (const body of bodies) {
      const refused = await save(user, body)
      expect([body, refused.status, refused.body.error.code]).toEqual([body, 400, 'invalid_request'])
    }
    expect((await save(user, whole(user, { bio: 'x'.repeat(1000), city: 'x'.repeat(120), displayName: 'x'.repeat(120) }))).status).toBe(200)
  })

  it('refuses a user who has not finished onboarding', async () => {
    const [nobody, early] = [await h.user(), await h.user()]
    await h.db.insert(profiles).values({ userId: early.id, username: 'early', displayName: 'Early' })
    for (const user of [nobody, early]) {
      const refused = await save(user, whole(user, { username: 'early' }))
      expect(refused.status).toBe(403)
      expect(refused.body.error.code).toBe('not_onboarded')
    }
    expect(await h.db.select().from(profileInterests)).toEqual([])
  })

  it('leaves one of the two profiles when two saves arrive at once', async () => {
    const user = await f.onboarded({ interests: [] })
    const [one, two] = [whole(user, { displayName: 'One', interests: ['Coffee', 'Art'] }), whole(user, { displayName: 'Two', interests: ['Music', 'Food'] })]
    const answers = await Promise.all([save(user, one), save(user, two)])
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    const now = await stored(user)
    expect([one, two].map(sent => ({ displayName: sent.displayName, interests: sent.interests }))).toContainEqual({ displayName: now.displayName, interests: now.interests })
  })

  it('tells the user’s other devices and the people who list them to refetch', async () => {
    const [user, contact, asker, stranger] = [await f.onboarded(), await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.connect(user, contact)
    await f.request(asker, user)
    await f.connect(contact, stranger)
    const saved = await recording.request('/api/profile', { method: 'PUT', headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(whole(user)) })
    expect(saved.status).toBe(200)
    expect(published).toEqual([[user.id, contact.id, asker.id].sort()])
  })

  it('refuses a request without a session', async () => {
    expect((await h.request('PUT', '/api/profile', { body: { username: 'sam', displayName: 'Sam', bio: null, city: null, interests: [] } })).status).toBe(401)
  })
})

describe('/api/profile/details', () => {
  const empty = { education: '', occupation: '', languages: [], visibility: { education: false, occupation: false, languages: false } }
  const save = (user: TestUser, expectedRevision: number, facts: unknown) => put(user, '/api/profile/details', { expectedRevision, facts })
  const rows = (user: TestUser) => h.db.select().from(profileDetails).where(eq(profileDetails.userId, user.id))

  it('gives a user who has saved nothing empty details at revision 0, and writes nothing', async () => {
    const user = await h.user()
    const read = await get(user, '/api/profile/details')
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ revision: 0, facts: empty })
    expect(await rows(user)).toEqual([])
  })

  it('creates the row at revision 1 with the first save and gives back exactly what was sent', async () => {
    const user = await h.user()
    const facts = {
      education: 'B.S. Marine Biology, ’27', occupation: 'Lab tech "on call" \\ nights',
      languages: ['English', 'Español', '日本語', 'Klingon, {archaic} "tlhIngan"', 'back\\slash'],
      visibility: { education: true, occupation: false, languages: true },
    }
    const saved = await save(user, 0, facts)
    expect(saved.status).toBe(200)
    expect(ProfileDetailsSchema.parse(saved.body)).toEqual({ revision: 1, facts })
    expect((await get(user, '/api/profile/details')).body).toEqual(saved.body)
    expect((await save(user, 1, empty)).body).toEqual({ revision: 2, facts: empty })
  })

  it('refuses a save made against an older revision, a repeated save included', async () => {
    const user = await h.user()
    const facts = { ...empty, education: 'Physics' }
    await save(user, 0, facts)
    for (const expectedRevision of [0, 2]) {
      const refused = await save(user, expectedRevision, { ...empty, education: 'Chemistry' })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    }
    expect((await get(user, '/api/profile/details')).body).toEqual({ revision: 1, facts })
  })

  it('lets one of two saves made against the same revision through', async () => {
    const user = await h.user()
    const answers = await Promise.all(['Physics', 'Chemistry'].map(education => save(user, 0, { ...empty, education })))
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409])
    expect((await get(user, '/api/profile/details')).body.revision).toBe(1)
  })

  it('counts length in characters and refuses what is too long, repeated, blank or not storable', async () => {
    const user = await h.user()
    const refusals = [
      { ...empty, education: 'x'.repeat(121) }, { ...empty, occupation: '🪨'.repeat(121) }, { ...empty, languages: Array.from({ length: 13 }, (_, index) => `Language ${index}`) },
      { ...empty, languages: ['English', ' english '] }, { ...empty, languages: ['   '] }, { ...empty, languages: ['x'.repeat(61)] },
      { ...empty, education: 'nul\u0000' }, { ...empty, occupation: 'half \ud83d' }, { ...empty, visibility: { education: true, occupation: true } },
      { ...empty, hometown: 'Elsewhere' }, { education: '', occupation: '', languages: [] },
    ]
    for (const facts of refusals) {
      const refused = await save(user, 0, facts)
      expect([facts, refused.status, refused.body.error.code]).toEqual([facts, 400, 'invalid_request'])
    }
    expect(await rows(user)).toEqual([])
    const widest = { ...empty, education: '🪨'.repeat(120), languages: Array.from({ length: 12 }, (_, index) => `${index}`.padEnd(60, 'x')) }
    expect((await save(user, 0, widest)).body).toEqual({ revision: 1, facts: widest })
  })

  it('refuses requests without a session', async () => {
    expect((await h.request('GET', '/api/profile/details')).status).toBe(401)
    expect((await h.request('PUT', '/api/profile/details', { body: { expectedRevision: 0, facts: empty } })).status).toBe(401)
  })
})

describe('/api/profile/customization', () => {
  const defaults = { interestOrder: [], audiences: { education: 'both', occupation: 'both', languages: 'both' }, gardenItem: null, prompts: [], datingBio: null }
  const save = (user: TestUser, expectedRevision: number, customization: unknown) => put(user, '/api/profile/customization', { expectedRevision, customization })
  const read = async (user: TestUser) => (await get(user, '/api/profile/customization')).body

  it('gives a user who has saved nothing the defaults at revision 0, and writes nothing', async () => {
    const user = await h.user()
    expect(await read(user)).toEqual({ revision: 0, customization: defaults })
    expect(await h.db.select().from(profileCustomizations)).toEqual([])
  })

  it('saves the whole presentation and gives it back', async () => {
    const user = await f.onboarded({ interests: ['Coffee', 'Music', 'Art'] })
    const customization = {
      interestOrder: ['Art', 'Coffee'],
      audiences: { education: 'friends', occupation: 'dating', languages: 'both' },
      gardenItem: 'pebble',
      prompts: [{ id: 'study-spot', answer: 'Third floor of the library' }, { id: 'ask-me-about', answer: 'Tide pools', audience: 'friends' }, { id: 'first-date', answer: 'A long walk', audience: 'dating' }],
      datingBio: 'Looking for someone to explore the island with.',
    }
    const saved = await save(user, 0, customization)
    expect(saved.status).toBe(200)
    expect(ProfileCustomizationSchema.parse(saved.body)).toEqual({ revision: 1, customization })
    expect(await read(user)).toEqual(saved.body)
    expect((await save(user, 1, defaults)).body).toEqual({ revision: 2, customization: defaults })
  })

  it('refuses a save made against an older revision', async () => {
    const user = await f.onboarded()
    await save(user, 0, { ...defaults, datingBio: 'First' })
    const refused = await save(user, 0, { ...defaults, datingBio: 'Second' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect((await read(user)).customization.datingBio).toBe('First')
  })

  it('orders only interests that are saved on the profile', async () => {
    const user = await f.onboarded({ interests: ['Coffee', 'Music'] })
    const refused = await save(user, 0, { ...defaults, interestOrder: ['Music', 'Art'] })
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('interest_not_saved')
    for (const interestOrder of [['Coffee', 'Coffee'], ['a', 'b', 'c', 'd', 'e', 'f'], ['']]) {
      expect((await save(user, 0, { ...defaults, interestOrder })).body.error.code).toBe('invalid_request')
    }
    expect((await read(user)).revision).toBe(0)
  })

  it('puts on show only the pebble or a movable Garden item the user has placed', async () => {
    const [user, other] = [await f.onboarded(), await f.onboarded()]
    await h.db.insert(gardenWallets).values([{ userId: user.id, owned: ['bench', 'walkway'] }, { userId: other.id, owned: ['cafe'] }])
    for (const gardenItem of ['cafe', 'walkway', 'fountain']) {
      const refused = await save(user, 0, { ...defaults, gardenItem })
      expect([gardenItem, refused.status, refused.body.error.code]).toEqual([gardenItem, 400, 'garden_item_not_owned'])
    }
    expect((await save(user, 0, { ...defaults, gardenItem: 'Bench!' })).body.error.code).toBe('invalid_request')
    expect((await save(user, 0, { ...defaults, gardenItem: 'bench' })).body.customization.gardenItem).toBe('bench')
    expect((await save(await f.onboarded(), 0, { ...defaults, gardenItem: 'pebble' })).status).toBe(200)
  })

  it('takes up to three prompts in each mode and keeps Dating’s questions in Dating', async () => {
    const user = await f.onboarded()
    const answer = (id: string, audience?: string) => ({ id, answer: 'An answer', ...(audience ? { audience } : {}) })
    const refusals = [
      [answer('study-spot'), answer('ask-me-about'), answer('get-along'), answer('currently')],
      [answer('study-spot'), answer('study-spot')],
      [answer('first-date', 'both')],
      [answer('favourite-colour')],
      [{ id: 'study-spot', answer: ' padded ' }], [{ id: 'study-spot', answer: 'x'.repeat(151) }], [{ id: 'study-spot', answer: '' }], [{ id: 'study-spot', answer: 'two\nlines' }],
      [{ id: 'study-spot', answer: 'half \ud83d' }], [{ id: 'study-spot', answer: 'Fine', pinned: true }],
    ]
    for (const prompts of refusals) {
      const refused = await save(user, 0, { ...defaults, prompts })
      expect([prompts, refused.status, refused.body.error.code]).toEqual([prompts, 400, 'invalid_request'])
    }
    const six = [answer('study-spot', 'friends'), answer('ask-me-about', 'friends'), answer('get-along', 'friends'), answer('first-date'), answer('green-flag', 'dating'), answer('currently', 'dating')]
    expect((await save(user, 0, { ...defaults, prompts: six })).body.customization.prompts).toEqual(six)
  })

  it('refuses a Dating bio that is empty, padded or too long, and a presentation with a part missing', async () => {
    const user = await f.onboarded()
    for (const datingBio of ['', ' padded', 'x'.repeat(1001), 'nul\u0000']) {
      expect((await save(user, 0, { ...defaults, datingBio })).body.error.code).toBe('invalid_request')
    }
    const { prompts, datingBio, ...older } = defaults
    for (const customization of [{ ...older, prompts }, { ...older, datingBio }, { ...defaults, audiences: { education: 'both', occupation: 'everyone', languages: 'both' } }, { ...defaults, theme: 'dark' }]) {
      const refused = await save(user, 0, customization)
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('invalid_request')
    }
    expect((await save(user, 0, { ...defaults, datingBio: 'x'.repeat(1000) })).status).toBe(200)
  })

  it('shows the owner what others are shown once an interest or a Garden item is gone', async () => {
    const user = await f.onboarded({ interests: ['Coffee', 'Music'] })
    await h.db.insert(gardenWallets).values({ userId: user.id, owned: ['bench'] })
    await save(user, 0, { ...defaults, interestOrder: ['Music', 'Coffee'], gardenItem: 'bench' })
    await h.db.delete(profileInterests).where(eq(profileInterests.label, 'Music'))
    await h.db.update(gardenWallets).set({ owned: [] }).where(eq(gardenWallets.userId, user.id))
    expect((await read(user)).customization).toMatchObject({ interestOrder: ['Coffee'], gardenItem: null })
  })

  it('refuses requests without a session', async () => {
    expect((await h.request('GET', '/api/profile/customization')).status).toBe(401)
    expect((await h.request('PUT', '/api/profile/customization', { body: { expectedRevision: 0, customization: defaults } })).status).toBe(401)
  })
})

describe('GET /api/profiles/:userId', () => {
  const view = (viewer: TestUser, person: TestUser | string, mode = 'friends') =>
    get(viewer, `/api/profiles/${typeof person === 'string' ? person : person.id}?mode=${mode}`)

  /** A profile with something in every part, and a choice of who sees each. */
  async function presented(person: TestUser) {
    await h.db.insert(profileDetails).values({
      userId: person.id, revision: 1, education: 'Marine Biology', occupation: 'Lab tech', languages: ['English', 'Español'],
      showEducation: true, showOccupation: true, showLanguages: true,
    })
    await h.db.insert(gardenWallets).values({ userId: person.id, owned: ['bench'] })
    await h.db.insert(profileCustomizations).values({
      userId: person.id, revision: 1, interestOrder: ['Art', 'Coffee'], educationAudience: 'friends', occupationAudience: 'dating', languagesAudience: 'both',
      gardenItem: 'bench', datingBio: 'The Dating bio.',
      prompts: [{ id: 'study-spot', answer: 'The library' }, { id: 'ask-me-about', answer: 'Tide pools', audience: 'friends' }, { id: 'currently', answer: 'Sourdough', audience: 'dating' }, { id: 'first-date', answer: 'A long walk' }],
    })
  }

  it('shows a contact the Friends view of a profile: age, not birthdate, and only what its owner shows there', async () => {
    const [person, contact] = [await f.onboarded({ interests: ['Coffee', 'Music', 'Art'], birthdate: turns(23, -10) }), await f.onboarded()]
    await presented(person)
    const second = await f.photo(person, 2)
    await h.db.update(photos).set({ caption: 'At the lake' }).where(eq(photos.id, second.id))
    await f.connect(person, contact)
    const read = await view(contact, person)
    expect(read.status).toBe(200)
    const [first] = await h.db.select({ id: photos.id }).from(photos).where(eq(photos.userId, person.id)).orderBy(asc(photos.position))
    expect(ProfileViewSchema.parse(read.body)).toEqual({
      id: person.id, displayName: `User ${person.id.slice(0, 8)}`, age: 23, city: 'Stony Brook', bio: 'Here for coffee and long walks.',
      interests: ['Art', 'Coffee', 'Music'], topInterest: 'Art',
      details: { education: 'Marine Biology', occupation: null, languages: ['English', 'Español'] },
      prompts: [{ id: 'study-spot', answer: 'The library' }, { id: 'ask-me-about', answer: 'Tide pools', audience: 'friends' }],
      gardenItem: 'bench',
      photos: [{ id: first!.id, caption: null }, { id: second.id, caption: 'At the lake' }],
    })
    expect(Object.keys(read.body)).not.toContain('birthdate')
    expect(Object.keys(read.body)).not.toContain('username')
  })

  it('shows the Dating view to the person themself and to someone Dating may show them to, and the Friends view to anyone else who asks for it', async () => {
    const [person, match, friend] = [await f.dater(), await f.dater(), await f.onboarded()]
    await presented(person)
    await f.connect(person, match, 'dating')
    await f.connect(person, friend)
    const dating = {
      bio: 'The Dating bio.', details: { education: null, occupation: 'Lab tech', languages: ['English', 'Español'] },
      prompts: [{ id: 'study-spot', answer: 'The library' }, { id: 'currently', answer: 'Sourdough', audience: 'dating' }, { id: 'first-date', answer: 'A long walk' }],
    }
    expect((await view(person, person, 'dating')).body).toMatchObject(dating)
    expect((await view(match, person, 'dating')).body).toMatchObject(dating)
    const friends = (await view(friend, person, 'friends')).body
    expect(friends).toMatchObject({ bio: 'Here for coffee and long walks.', details: { education: 'Marine Biology', occupation: null } })
    expect((await view(friend, person, 'dating')).body).toEqual(friends)
    expect((await view(match, person, 'friends')).body).toEqual(friends)
  })

  it('hides a detail its owner does not show, an empty one, and a Garden item that is no longer placed', async () => {
    const [person, contact] = [await f.onboarded({ interests: ['Coffee'] }), await f.onboarded()]
    await presented(person)
    await f.connect(person, contact)
    await h.db.update(profileDetails).set({ showEducation: false, languages: [] }).where(eq(profileDetails.userId, person.id))
    await h.db.update(gardenWallets).set({ owned: [] }).where(eq(gardenWallets.userId, person.id))
    expect((await view(contact, person)).body).toMatchObject({
      details: { education: null, occupation: null, languages: [] }, gardenItem: null,
      // 'Art' is ranked first but no longer an interest.
      interests: ['Coffee'], topInterest: 'Coffee',
    })
  })

  it('gives a profile with nothing but onboarding its plain form', async () => {
    const [person, contact] = [await f.onboarded({ interests: [], photo: false }), await f.onboarded()]
    await f.connect(person, contact)
    expect((await view(contact, person)).body).toMatchObject({ interests: [], topInterest: null, details: { education: null, occupation: null, languages: [] }, prompts: [], gardenItem: null, photos: [] })
  })

  it('is there for the other side of a waiting request while both are discoverable', async () => {
    const [person, asker] = [await f.friend(), await f.friend({ at: { latitude: 34.05, longitude: -118.24 } })]
    expect((await view(asker, person)).status).toBe(404)
    await f.request(asker, person)
    expect((await view(asker, person)).status).toBe(200)
    expect((await view(person, asker)).status).toBe(200)
    await f.saveSettings(person, { discoverable: false })
    expect((await view(asker, person)).status).toBe(404)
  })

  it('is there for someone Friends or Dating may show the person to right now', async () => {
    const [person, friendsCandidate, datingCandidate] = [await f.friend(), await f.friend(), await f.dater()]
    await f.inDating(person)
    for (const [viewer, mode] of [[friendsCandidate, 'friends'], [datingCandidate, 'dating']] as const) {
      const read = await view(viewer, person, mode)
      expect(read.status).toBe(200)
      expect(read.body).toMatchObject({ id: person.id, displayName: `User ${person.id.slice(0, 8)}` })
      expect(read.body.photos).toHaveLength(1)
      expect((await view(person, viewer, mode)).status).toBe(200)
    }
  })

  it('is not there for a candidate who is blocked, undiscoverable, out of the area or only in the other mode', async () => {
    const person = await f.friend({ radiusMiles: 5 })
    const [blocked, undiscoverable, far, dater] = [await f.friend(), await f.friend(), await f.friend({ at: milesNorth(CAMPUS, 30) }), await f.dater()]
    await f.block(person, blocked)
    await f.saveSettings(undiscoverable, { discoverable: false })
    for (const viewer of [blocked, undiscoverable, far, dater]) {
      for (const mode of ['friends', 'dating']) expect((await view(viewer, person, mode)).status).toBe(404)
      expect((await view(person, viewer)).status).toBe(404)
    }
  })

  it('is not there for a stranger or a blocked contact', async () => {
    const [person, stranger, contact] = [await f.onboarded(), await f.onboarded(), await f.onboarded()]
    await f.connect(person, contact)
    await f.block(contact, person)
    for (const viewer of [stranger, contact]) {
      const refused = await view(viewer, person)
      expect(refused.status).toBe(404)
      expect(refused.body.error).toEqual({ code: 'not_found', message: 'This profile isn’t available.' })
    }
    expect((await view(person, contact)).status).toBe(404)
  })

  it('refuses an unknown person, a user without a profile, a malformed id, a missing or unknown mode, and no session', async () => {
    const [viewer, nobody] = [await f.onboarded(), await h.user()]
    expect((await view(viewer, crypto.randomUUID())).status).toBe(404)
    expect((await view(nobody, nobody)).status).toBe(404)
    expect((await view(viewer, 'someone')).status).toBe(400)
    expect((await view(viewer, viewer, 'events')).body.error.code).toBe('invalid_request')
    expect((await get(viewer, `/api/profiles/${viewer.id}`)).body.error.code).toBe('invalid_request')
    expect((await get(viewer, `/api/profiles/${viewer.id}?mode=friends&as=${nobody.id}`)).body.error.code).toBe('invalid_request')
    expect((await h.request('GET', `/api/profiles/${viewer.id}?mode=friends`)).status).toBe(401)
  })
})

describe('profileViews', () => {
  it('answers for many people at once and leaves out whoever has no profile', async () => {
    const [viewer, first, second, unprofiled] = [await f.friend(), await f.friend(), await f.friend({ interests: ['Music', 'Art'] }), await h.user()]
    const views = await profileViews(h.db, viewer.id, 'friends', [second.id, unprofiled.id, first.id, crypto.randomUUID()])
    expect([...views.keys()].sort()).toEqual([first.id, second.id].sort())
    expect(views.get(second.id)).toMatchObject({ id: second.id, interests: ['Music', 'Art'], age: 21 })
    expect(views.get(first.id)!.photos).toHaveLength(1)
    expect((await profileViews(h.db, viewer.id, 'friends', [])).size).toBe(0)
  })

  it('leaves out whoever is outside the viewer\'s profile audience', async () => {
    const [viewer, candidate, far] = [await f.friend(), await f.friend(), await f.friend({ at: { latitude: 34.05, longitude: -118.24 } })]
    const views = await profileViews(h.db, viewer.id, 'friends', [candidate.id, far.id])
    expect([...views.keys()]).toEqual([candidate.id])
    expect(views.get(candidate.id)!.photos).toHaveLength(1)
  })

  it('gives the Dating view of each person only where Dating may show the two to each other', async () => {
    // `other` is someone Friends may show the viewer, and Dating may not.
    const [viewer, match, other] = [await f.dater(), await f.dater(), await f.friend()]
    await f.inFriends(viewer)
    for (const person of [match, other]) await h.db.insert(profileCustomizations).values({ userId: person.id, revision: 1, datingBio: 'For Dating.' })
    const views = await profileViews(h.db, viewer.id, 'dating', [match.id, other.id])
    expect(views.get(match.id)!.bio).toBe('For Dating.')
    expect(views.get(other.id)!.bio).toBe('Here for coffee and long walks.')
    expect((await profileViews(h.db, viewer.id, 'friends', [match.id])).get(match.id)!.bio).toBe('Here for coffee and long walks.')
  })
})
