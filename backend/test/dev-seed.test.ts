import { describe, expect, it } from 'vitest'
import { DEV_PASSWORD, emailOf, seedDevDatabase } from '../tools/dev-seed/seed.js'
import { createHarness } from './harness.js'

const h = createHarness()

async function signIn(handle: string) {
  const signedIn = await h.request('POST', '/api/auth/sign-in/email', { body: { email: emailOf(handle), password: DEV_PASSWORD } })
  expect(signedIn.status).toBe(200)
  return signedIn.headers.get('set-auth-token')!
}

describe('the development seed', () => {
  it('fills an empty database with people in every state the app shows', async () => {
    const ids = await seedDevDatabase(h.deps)
    const ada = await signIn('ada')

    expect((await h.request('GET', '/api/account', { token: ada })).body).toMatchObject({ onboarded: true, profile: { username: 'ada' } })
    expect((await h.request('GET', '/api/photos', { token: ada })).body.photos).toHaveLength(2)
    const friends = await h.request('POST', '/api/friends/recommendations', { token: ada, body: { excludedIds: [] } })
    expect(friends.body.candidates.map((card: { id: string }) => card.id)).toEqual(expect.arrayContaining([ids.eli]))
    const dating = await h.request('POST', '/api/dating/recommendations', { token: ada, body: { excludedIds: [] } })
    expect(dating.body.candidates.map((card: { id: string }) => card.id)).toEqual(expect.arrayContaining([ids.gus]))

    const inbox = await h.request('GET', '/api/conversations', { token: ada })
    expect(inbox.body.items).toEqual([expect.objectContaining({ person: expect.objectContaining({ id: ids.ben }) })])
    const history = await h.request('GET', `/api/conversations/${inbox.body.items[0].id}/messages`, { token: ada })
    expect(history.body.items).toHaveLength(3)
    const incoming = await h.request('GET', '/api/connections/requests/incoming', { token: ada })
    expect(incoming.body.items.map((item: { person: { id: string } }) => item.person.id)).toEqual([ids.cleo])
    const blocked = await h.request('GET', '/api/blocks', { token: ada })
    expect(blocked.body.items.map((item: { userId: string }) => item.userId)).toEqual([ids.dan])
    const garden = await h.request('GET', '/api/garden', { token: ada })
    expect(garden.body).toMatchObject({ owned: ['flowers'] })
    expect(garden.body.balance).toBeGreaterThan(300)

    for (const handle of ['ben', 'cleo', 'dan', 'eli', 'fay', 'gus']) await signIn(handle)
  })

  it('refuses a database that already has users', async () => {
    await h.user()
    await expect(seedDevDatabase(h.deps)).rejects.toThrow(/already has users/)
  })
})
