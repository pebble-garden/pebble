import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { DatingPreferencesSchema } from '../../../shared/dating.js'
import { datingProfiles } from '../../src/dating/schema.js'
import { searchLocations } from '../../src/locations/schema.js'
import { createFixtures, type TestUser } from '../fixtures.js'
import { createHarness } from '../harness.js'

const h = createHarness()
const f = createFixtures(h)

const PATH = '/api/dating/preferences'
const EMPTY = { gender: '', sexuality: '', intent: '', style: '', heightInches: null, visibility: { gender: false, sexuality: false, height: false }, clarifiedTargets: [] }
const profile = (values: Record<string, unknown> = {}) => ({
  gender: 'Woman', sexuality: 'Bisexual', intent: 'Long-term relationship', style: 'Monogamy', heightInches: 66,
  visibility: { gender: true, sexuality: false, height: true }, clarifiedTargets: [], ...values,
})
const search = (values: Record<string, unknown> = {}) => ({ ageMin: 21, ageMax: 30, radiusMiles: 15, searchLocationId: null, ...values })
const save = (values: Record<string, unknown> = {}) => ({ expectedRevision: 0, profile: profile(), search: null, ...values })
const put = (user: TestUser, body: unknown) => h.request('PUT', PATH, { token: user.token, body })
const read = async (user: TestUser) => (await h.request('GET', PATH, { token: user.token })).body
const stored = async (user: TestUser) => (await h.db.select().from(datingProfiles).where(eq(datingProfiles.userId, user.id)))[0]
const expire = (locationId: string) => h.db.update(searchLocations)
  .set({ createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) }).where(eq(searchLocations.id, locationId))

describe('GET /api/dating/preferences', () => {
  it('needs a session', async () => {
    expect((await h.request('GET', PATH)).status).toBe(401)
  })

  it('answers empty details, no search and Dating off at revision 0 before the first save', async () => {
    const answer = await h.request('GET', PATH, { token: (await h.user()).token })
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ revision: 0, enabled: false, profile: EMPTY, search: null })
    expect(DatingPreferencesSchema.safeParse(answer.body).success).toBe(true)
  })

  it('answers only the signed-in user\'s own preferences', async () => {
    const [a, b] = [await h.user(), await h.user()]
    await put(a, save())
    expect(await read(b)).toEqual({ revision: 0, enabled: false, profile: EMPTY, search: null })
  })

  it('names the search area and says whether it can still be used', async () => {
    const user = await f.onboarded()
    const area = await f.inDating(user)
    expect(await read(user)).toEqual({
      revision: 1,
      enabled: true,
      profile: { ...EMPTY, gender: 'Woman', sexuality: 'Bisexual', intent: 'Long-term relationship', style: 'Monogamy' },
      search: { ageMin: 18, ageMax: 99, radiusMiles: 25, searchArea: { id: area.id, areaLabel: 'Stony Brook', usable: true } },
    })
    await expire(area.id)
    expect((await read(user)).search.searchArea).toEqual({ id: area.id, areaLabel: 'Stony Brook', usable: false })
    await h.db.delete(searchLocations).where(eq(searchLocations.id, area.id))
    expect((await read(user)).search).toEqual({ ageMin: 18, ageMax: 99, radiusMiles: 25, searchArea: null })
  })
})

describe('PUT /api/dating/preferences', () => {
  it('needs a session', async () => {
    expect((await h.request('PUT', PATH, { body: save() })).status).toBe(401)
  })

  it('saves the details at revision 1 and each later save one further', async () => {
    const user = await h.user()
    const first = await put(user, save())
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ revision: 1, enabled: false, profile: profile(), search: null })
    const second = await put(user, save({ expectedRevision: 1, profile: profile({ intent: 'Something casual', heightInches: null, visibility: { gender: false, sexuality: true, height: false } }) }))
    expect(second.body).toMatchObject({ revision: 2, profile: { intent: 'Something casual', heightInches: null, visibility: { gender: false, sexuality: true, height: false } } })
    expect(await read(user)).toEqual(second.body)
  })

  it('keeps labels exactly as written, and a draft with nothing chosen yet', async () => {
    const user = await h.user()
    const draft = await put(user, save({ profile: EMPTY }))
    expect(draft.body).toEqual({ revision: 1, enabled: false, profile: EMPTY, search: null })
    const written = await put(user, save({ expectedRevision: 1, profile: profile({ gender: ' Genderfluid ', sexuality: 'Queer', clarifiedTargets: ['Nonbinary', 'Woman'] }) }))
    expect(written.body.profile).toMatchObject({ gender: ' Genderfluid ', sexuality: 'Queer', clarifiedTargets: ['Nonbinary', 'Woman'] })
  })

  it('saves a search, points it at an area the user chose for Dating, and clears it again', async () => {
    const user = await h.user()
    const area = await f.searchLocation(user, 'dating')
    const without = await put(user, save({ search: search() }))
    expect(without.body.search).toEqual({ ageMin: 21, ageMax: 30, radiusMiles: 15, searchArea: null })
    const pointed = await put(user, save({ expectedRevision: 1, search: search({ searchLocationId: area.id }) }))
    expect(pointed.body.search).toEqual({ ageMin: 21, ageMax: 30, radiusMiles: 15, searchArea: { id: area.id, areaLabel: 'Stony Brook', usable: true } })
    const cleared = await put(user, save({ expectedRevision: 2 }))
    expect(cleared.body.search).toBeNull()
    expect(await stored(user)).toMatchObject({ ageMin: null, ageMax: null, radiusMiles: null, searchLocationId: null })
  })

  it.each([
    ['a straight woman', { gender: 'Woman', sexuality: 'Straight' }, { targetsAnyone: false, targetGenders: ['Man'] }],
    ['a heterosexual man', { gender: 'Man', sexuality: 'Heterosexual' }, { targetsAnyone: false, targetGenders: ['Woman'] }],
    ['a gay man', { gender: 'Man', sexuality: 'Gay' }, { targetsAnyone: false, targetGenders: ['Man'] }],
    ['a lesbian', { gender: 'Woman', sexuality: 'Lesbian' }, { targetsAnyone: false, targetGenders: ['Woman'] }],
    ['a pansexual man', { gender: 'Man', sexuality: 'Pansexual' }, { targetsAnyone: true, targetGenders: [] }],
    ['someone who said who they want to meet', { gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman', 'Nonbinary'] }, { targetsAnyone: false, targetGenders: ['Woman', 'Nonbinary'] }],
    ['someone whose words settle it whatever they added', { gender: 'Woman', sexuality: 'Straight', clarifiedTargets: ['Woman'] }, { targetsAnyone: false, targetGenders: ['Man'] }],
    ['someone who has not said yet', { gender: 'Nonbinary', sexuality: 'Queer' }, { targetsAnyone: false, targetGenders: [] }],
    ['someone who gave only a gender', { gender: 'Woman', sexuality: '' }, { targetsAnyone: false, targetGenders: [] }],
  ])('stores who %s is shown to and shown', async (_name, identity, targets) => {
    const user = await h.user()
    await put(user, save({ profile: profile(identity) }))
    expect(await stored(user)).toMatchObject(targets)
  })

  it('works out who the owner wants to meet again on every save', async () => {
    const user = await h.user()
    await put(user, save({ profile: profile({ gender: 'Woman', sexuality: 'Bisexual' }) }))
    expect(await stored(user)).toMatchObject({ targetsAnyone: true, targetGenders: [] })
    await put(user, save({ expectedRevision: 1, profile: profile({ gender: 'Woman', sexuality: 'Lesbian' }) }))
    expect(await stored(user)).toMatchObject({ targetsAnyone: false, targetGenders: ['Woman'] })
    await put(user, save({ expectedRevision: 2, profile: profile({ gender: 'Woman', sexuality: 'Questioning' }) }))
    expect(await stored(user)).toMatchObject({ targetsAnyone: false, targetGenders: [] })
    // A save that changes nothing about them still writes them: stored targets are never trusted.
    await h.db.update(datingProfiles).set({ targetsAnyone: true, targetGenders: ['Man'] }).where(eq(datingProfiles.userId, user.id))
    await put(user, save({ expectedRevision: 3, profile: profile({ gender: 'Woman', sexuality: 'Questioning', intent: 'Something casual' }) }))
    expect(await stored(user)).toMatchObject({ targetsAnyone: false, targetGenders: [] })
  })

  it('never switches Dating on or off', async () => {
    const user = await f.dater()
    const area = (await read(user)).search.searchArea
    const saved = await put(user, save({ expectedRevision: 1, profile: profile({ intent: 'Something casual' }), search: search({ searchLocationId: area.id }) }))
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({ revision: 2, enabled: true, profile: { intent: 'Something casual' } })

    const paused = await f.dater({ enabled: false })
    expect((await put(paused, save({ expectedRevision: 1 }))).body.enabled).toBe(false)
  })

  it.each([
    ['incomplete details', { profile: profile({ style: '' }) }],
    ['nobody they want to meet', { profile: profile({ gender: 'Nonbinary', sexuality: 'Queer' }) }],
    ['no search', { search: null }],
    ['no search area', { search: search() }],
  ])('refuses to leave someone who has Dating on with %s', async (_name, values) => {
    const user = await f.dater()
    const area = (await read(user)).search.searchArea
    const refused = await put(user, save({ expectedRevision: 1, search: search({ searchLocationId: area.id }), ...values }))
    expect(refused.status).toBe(409)
    expect(refused.body.error.code).toBe('dating_enabled')
    expect(await read(user)).toMatchObject({ revision: 1, enabled: true, profile: { style: 'Monogamy', gender: 'Woman' }, search: { searchArea: { id: area.id } } })
  })

  it('lets someone who has Dating off save anything a draft may hold', async () => {
    const user = await f.dater({ enabled: false })
    expect((await put(user, save({ expectedRevision: 1, profile: EMPTY, search: null }))).status).toBe(200)
  })

  it('wants the people to meet cleared in the save that changes gender or sexuality', async () => {
    const user = await h.user()
    await put(user, save({ profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman'] }) }))
    for (const identity of [{ gender: 'Agender', sexuality: 'Queer' }, { gender: 'Nonbinary', sexuality: 'Fluid' }, { gender: 'Woman', sexuality: 'Straight' }]) {
      const refused = await put(user, save({ expectedRevision: 1, profile: profile({ ...identity, clarifiedTargets: ['Woman'] }) }))
      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('identity_change_keeps_targets')
    }
    expect((await read(user)).profile).toMatchObject({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman'] })

    const cleared = await put(user, save({ expectedRevision: 1, profile: profile({ gender: 'Agender', sexuality: 'Queer', clarifiedTargets: [] }) }))
    expect(cleared.status).toBe(200)
    const confirmed = await put(user, save({ expectedRevision: 2, profile: profile({ gender: 'Agender', sexuality: 'Queer', clarifiedTargets: ['Man', 'Woman'] }) }))
    expect(confirmed.body.profile.clarifiedTargets).toEqual(['Man', 'Woman'])
  })

  it('counts half an identity as one: completing it also wants the people to meet cleared', async () => {
    const user = await h.user()
    await put(user, save({ profile: { ...EMPTY, gender: 'Nonbinary' } }))
    const refused = await put(user, save({ expectedRevision: 1, profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman'] }) }))
    expect(refused.body.error.code).toBe('identity_change_keeps_targets')
  })

  it('takes the people to meet together with a first identity', async () => {
    const user = await h.user()
    await put(user, save({ profile: EMPTY }))
    const saved = await put(user, save({ expectedRevision: 1, profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman'] }) }))
    expect(saved.status).toBe(200)
  })

  it('refuses a save made against an older revision and changes nothing', async () => {
    const user = await h.user()
    await put(user, save())
    const stale = await put(user, save({ profile: profile({ style: 'Non-monogamy' }) }))
    expect(stale.status).toBe(409)
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 1 } })
    expect(await read(user)).toMatchObject({ revision: 1, profile: { style: 'Monogamy' } })
    const ahead = await put(await h.user(), save({ expectedRevision: 4 }))
    expect(ahead.body.error).toMatchObject({ code: 'revision_conflict', details: { revision: 0 } })
  })

  it('lets one of two saves made at once through', async () => {
    const user = await h.user()
    const results = await Promise.all(['Monogamy', 'Non-monogamy'].map(style => put(user, save({ profile: profile({ style }) }))))
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect(await read(user)).toEqual(results.find(result => result.status === 200)!.body)
  })

  it.each([
    ['belongs to someone else', async () => (await f.searchLocation(await h.user(), 'dating')).id],
    ['was chosen for Friends', async (user: TestUser) => (await f.searchLocation(user, 'friends')).id],
    ['does not exist', async () => crypto.randomUUID()],
    ['has expired', async (user: TestUser) => {
      const area = await f.searchLocation(user, 'dating')
      await expire(area.id)
      return area.id
    }],
    ['started from the device while the location setting is off', async (user: TestUser) => (await f.searchLocation(user, 'dating', { origin: 'device-assisted' })).id],
  ] as [string, (user: TestUser) => Promise<string>][])('refuses a search area that %s and saves nothing', async (_name, locationFor) => {
    const user = await h.user()
    await put(user, save())
    const refused = await put(user, save({ expectedRevision: 1, profile: profile({ style: 'Non-monogamy' }), search: search({ searchLocationId: await locationFor(user) }) }))
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('search_area_unavailable')
    expect(await read(user)).toMatchObject({ revision: 1, profile: { style: 'Monogamy' }, search: null })
  })

  it.each([
    ['an intent that is not one of the choices', { profile: profile({ intent: 'Marriage' }) }],
    ['a style that is not one of the choices', { profile: profile({ style: 'Open' }) }],
    ['a height under 24 inches', { profile: profile({ heightInches: 23 }) }],
    ['a height over 107 inches', { profile: profile({ heightInches: 108 }) }],
    ['a height that is not whole', { profile: profile({ heightInches: 66.5 }) }],
    ['a gender over 120 characters', { profile: profile({ gender: 'x'.repeat(121) }) }],
    ['a gender of spaces', { profile: profile({ gender: '   ' }) }],
    ['more than four people to meet', { profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['A', 'B', 'C', 'D', 'E'] }) }],
    ['the same people to meet twice', { profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: ['Woman', 'Woman'] }) }],
    ['an empty entry among the people to meet', { profile: profile({ gender: 'Nonbinary', sexuality: 'Queer', clarifiedTargets: [''] }) }],
    ['people to meet before an identity', { profile: { ...EMPTY, gender: 'Nonbinary', clarifiedTargets: ['Woman'] } }],
    ['a visibility choice left out', { profile: profile({ visibility: { gender: true, sexuality: true } }) }],
    ['Dating switched on inside the details', { profile: profile({ enabled: true }) }],
    ['Dating switched on beside the details', { enabled: true }],
    ['stored targets sent by the client', { profile: profile({ targetsAnyone: true }) }],
    ['a search with the minimum age above the maximum', { search: search({ ageMin: 31 }) }],
    ['a search for people under 18', { search: search({ ageMin: 17 }) }],
    ['a search with a radius of 0', { search: search({ radiusMiles: 0 }) }],
    ['a search with a radius over 100', { search: search({ radiusMiles: 101 }) }],
    ['a search with a field it does not know', { search: search({ goals: [] }) }],
    ['a search area id that is not an id', { search: search({ searchLocationId: 'campus' }) }],
    ['details left out', { profile: undefined }],
  ])('refuses %s', async (_name, values) => {
    const user = await h.user()
    const refused = await put(user, save(values))
    expect(refused.status).toBe(400)
    expect(refused.body.error.code).toBe('invalid_request')
    expect(await stored(user)).toBeUndefined()
  })

  it('stops a user who saves too often', async () => {
    const user = await h.user()
    for (let attempt = 0; attempt < 30; attempt++) await put(user, {})
    const limited = await put(user, save())
    expect(limited.status).toBe(429)
    expect(limited.body.error.code).toBe('rate_limited')
  })
})
