import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { datingClient } from '../../src/features/matchmaking/dating-client'
import { friendsClient } from '../../src/features/matchmaking/friends-client'
import { scheduleClient } from '../../src/features/matchmaking/schedule-client'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { vi.unstubAllGlobals() })

const ada = '00000000-0000-4000-8000-000000000001'
const sent = () => fetchMock.mock.calls.map(([url, request]) => [request.method, url, request.body === undefined ? undefined : JSON.parse(String(request.body))])

it('asks each mode for the next people, leaving out those already shown', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ candidates: [], algorithmVersion: 'friends-rules-v1' }))
    .mockResolvedValueOnce(Response.json({ candidates: [], algorithmVersion: 'dating-rules-v1' }))
  expect(await friendsClient.recommendations([ada])).toEqual({ candidates: [], algorithmVersion: 'friends-rules-v1' })
  expect(await datingClient.recommendations([])).toEqual({ candidates: [], algorithmVersion: 'dating-rules-v1' })
  expect(sent()).toEqual([
    ['POST', '/api/friends/recommendations', { excludedIds: [ada], limit: 10 }],
    ['POST', '/api/dating/recommendations', { excludedIds: [], limit: 10 }],
  ])
})

it('asks to connect in the mode the card came from, with an empty POST', async () => {
  fetchMock.mockImplementation(async () => Response.json({ status: 'sent', conversationId: null }))
  await friendsClient.request(ada)
  await datingClient.request(ada)
  expect(sent()).toEqual([['POST', `/api/friends/requests/${ada}`, undefined], ['POST', `/api/dating/requests/${ada}`, undefined]])
})

it('starts Friends and switches Dating with the revision it read', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json({ eligible: true, reason: null, profileReady: true, areaReady: true }))
    .mockResolvedValueOnce(Response.json({ eligible: true, enabled: true, reason: null, profileReady: true, areaReady: true, revision: 4 }))
  await friendsClient.start()
  expect(await datingClient.setEnabled({ expectedRevision: 3, enabled: true })).toMatchObject({ enabled: true, revision: 4 })
  expect(sent()).toEqual([['POST', '/api/friends/start', undefined], ['PUT', '/api/dating/enabled', { expectedRevision: 3, enabled: true }]])
})

it('reads and saves the schedule settings', async () => {
  const schedule = { revision: 1, timeZone: 'America/New_York', showAvailability: true }
  fetchMock.mockImplementation(async () => Response.json(schedule))
  await scheduleClient.schedule()
  await scheduleClient.saveSchedule({ expectedRevision: 0, timeZone: 'America/New_York', showAvailability: true })
  expect(sent()).toEqual([['GET', '/api/schedule', undefined], ['PUT', '/api/schedule', { expectedRevision: 0, timeZone: 'America/New_York', showAvailability: true }]])
})

it('passes a refusal on with the API code, and does not send a request again by itself', async () => {
  fetchMock.mockResolvedValue(Response.json({ error: { code: 'request_limit', message: 'No requests left today.' } }, { status: 429 }))
  const refusal = await friendsClient.request(ada).catch((failure: unknown) => failure)
  expect(refusal).toBeInstanceOf(ApiRequestError)
  expect(refusal).toMatchObject({ status: 429, code: 'request_limit', message: 'No requests left today.' })
  expect(fetchMock).toHaveBeenCalledOnce()
})

it('refuses an answer that does not fit the card schema', async () => {
  fetchMock.mockResolvedValue(Response.json({ candidates: [{ id: ada }], algorithmVersion: 'friends-rules-v1' }))
  await expect(friendsClient.recommendations([])).rejects.toMatchObject({ code: 'invalid_response' })
})
