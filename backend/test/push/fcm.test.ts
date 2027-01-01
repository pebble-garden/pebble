import { createVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { fcmSender, readServiceAccount } from '../../src/push/fcm.js'
import type { PushMessage } from '../../src/push/sender.js'

// Google is played by a function here: its token endpoint and FCM's send endpoint, answering in
// the shapes their documentation gives. Nothing in this file reaches the network.

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const EMAIL = 'push@pebble-test.iam.gserviceaccount.com'
const keyFile = (changes: Record<string, unknown> = {}) => JSON.stringify({ type: 'service_account', project_id: 'pebble-test', client_email: EMAIL, private_key: PEM, ...changes })

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SEND_URL = 'https://fcm.googleapis.com/v1/projects/pebble-test/messages:send'
const DEVICE = 'device-token-0123456789'
const MESSAGE: PushMessage = { kind: 'connection_request', title: 'New connection request', body: 'Someone would like to connect.' }
const START = Date.parse('2026-12-17T12:00:00.000Z')
const FCM_ERROR = 'type.googleapis.com/google.firebase.fcm.v1.FcmError'

type Answer = () => Response | Promise<Response>
const accepted: Answer = () => Response.json({ name: 'projects/pebble-test/messages/0:1700000000000000%0' })
const refusal = (status: number, error: object): Answer => () => Response.json({ error }, { status })

/** Google as the sender meets it. It grants `access-1`, `access-2`, … and takes every message unless told otherwise. */
function google(answers: { token?: Answer, send?: Answer } = {}) {
  let grants = 0
  const grant: Answer = () => Response.json({ access_token: `access-${++grants}`, expires_in: 3600, token_type: 'Bearer' })
  const network = vi.fn<typeof fetch>(async input => (String(input) === TOKEN_URL ? (answers.token ?? grant)() : (answers.send ?? accepted)()))
  const requestsTo = (url: string) => network.mock.calls.filter(call => String(call[0]) === url).map(call => call[1]!)
  return { network, answers, tokenRequests: () => requestsTo(TOKEN_URL), sends: () => requestsTo(SEND_URL) }
}

const bearers = (requests: RequestInit[]) => requests.map(request => new Headers(request.headers).get('Authorization'))
const decoded = (part: string | undefined): unknown => JSON.parse(Buffer.from(part!, 'base64url').toString())

describe('readServiceAccount', () => {
  it('reads the key file of a service account', () => {
    const account = readServiceAccount(keyFile())
    expect(account).toMatchObject({ projectId: 'pebble-test', clientEmail: EMAIL })
    expect(account.privateKey.type).toBe('private')
  })

  it('refuses anything else, without repeating it', () => {
    const refused = ['', 'not json', '[]', '{}', keyFile({ project_id: '' }), keyFile({ client_email: undefined }), keyFile({ private_key: 'hunter2-is-not-a-key' }), PEM]
    for (const value of refused) {
      const read = () => readServiceAccount(value)
      expect(read).toThrow('FCM_SERVICE_ACCOUNT_JSON must be the key file of a Firebase service account: JSON with project_id, client_email and private_key.')
      expect(read).not.toThrow(/hunter2|BEGIN PRIVATE KEY/)
    }
  })
})

describe('the access token', () => {
  it('is asked of Google with a request the service account signed', async () => {
    const g = google()

    await fcmSender(readServiceAccount(keyFile()), g.network, () => START).send(DEVICE, MESSAGE)

    const [request, ...others] = g.tokenRequests()
    expect(others).toEqual([])
    expect(request!.method).toBe('POST')
    expect(request!.signal).toBeInstanceOf(AbortSignal)
    const form = new URLSearchParams(String(request!.body))
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const [header, claims, signature] = form.get('assertion')!.split('.')
    expect(decoded(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decoded(claims)).toEqual({ iss: EMAIL, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: TOKEN_URL, iat: START / 1000, exp: START / 1000 + 3600 })
    expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature!, 'base64url')).toBe(true)
  })

  it('is used until a minute before it runs out', async () => {
    const g = google()
    let now = START
    const sender = fcmSender(readServiceAccount(keyFile()), g.network, () => now)

    await sender.send(DEVICE, MESSAGE)
    now = START + 3_539_000
    await sender.send(DEVICE, MESSAGE)
    expect(g.tokenRequests()).toHaveLength(1)

    now = START + 3_540_000
    await sender.send(DEVICE, MESSAGE)

    expect(g.tokenRequests()).toHaveLength(2)
    expect(bearers(g.sends())).toEqual(['Bearer access-1', 'Bearer access-1', 'Bearer access-2'])
  })

  it('is asked for once by sends that start together', async () => {
    const g = google()
    const sender = fcmSender(readServiceAccount(keyFile()), g.network, () => START)

    await Promise.all([sender.send(DEVICE, MESSAGE), sender.send(DEVICE, MESSAGE), sender.send(DEVICE, MESSAGE)])

    expect(g.tokenRequests()).toHaveLength(1)
    expect(bearers(g.sends())).toEqual(['Bearer access-1', 'Bearer access-1', 'Bearer access-1'])
  })

  it('refused by Google fails the send with Google\'s reason, and is asked for again next time', async () => {
    const g = google({ token: () => Response.json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, { status: 400 }) })
    const sender = fcmSender(readServiceAccount(keyFile()), g.network, () => START)

    await expect(sender.send(DEVICE, MESSAGE)).rejects.toThrow('Google refused the service account: invalid_grant')
    expect(g.sends()).toEqual([])

    g.answers.token = undefined
    expect(await sender.send(DEVICE, MESSAGE)).toEqual({ outcome: 'sent' })
    expect(g.tokenRequests()).toHaveLength(2)
  })

  it('that Google cannot give fails the send', async () => {
    const down = google({ token: () => new Response('<html>Bad gateway</html>', { status: 502 }) })
    await expect(fcmSender(readServiceAccount(keyFile()), down.network).send(DEVICE, MESSAGE)).rejects.toThrow('Google refused the service account: HTTP 502')

    const odd = google({ token: () => Response.json({ token_type: 'Bearer' }) })
    await expect(fcmSender(readServiceAccount(keyFile()), odd.network).send(DEVICE, MESSAGE)).rejects.toThrow('Google answered the service account without an access token')
    expect(odd.sends()).toEqual([])
  })
})

describe('sending', () => {
  it('hands the notification to the project of the service account', async () => {
    const g = google()

    expect(await fcmSender(readServiceAccount(keyFile()), g.network, () => START).send(DEVICE, MESSAGE)).toEqual({ outcome: 'sent' })

    const [request, ...others] = g.sends()
    expect(others).toEqual([])
    expect(request!.method).toBe('POST')
    expect(request!.signal).toBeInstanceOf(AbortSignal)
    expect(new Headers(request!.headers).get('Content-Type')).toBe('application/json')
    expect(bearers([request!])).toEqual(['Bearer access-1'])
    expect(JSON.parse(String(request!.body))).toEqual({
      message: {
        token: DEVICE,
        notification: { title: 'New connection request', body: 'Someone would like to connect.' },
        data: { kind: 'connection_request' },
        android: { priority: 'HIGH', notification: { channel_id: 'default' } },
      },
    })
  })

  it.each([
    ['a device FCM no longer knows', 404, { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND', details: [{ '@type': FCM_ERROR, 'errorCode': 'UNREGISTERED' }] }],
    ['a token that never was one', 400, { code: 400, message: 'The registration token is not a valid FCM registration token', status: 'INVALID_ARGUMENT', details: [{ '@type': FCM_ERROR, 'errorCode': 'INVALID_ARGUMENT' }] }],
  ])('reports %s as unregistered', async (_what, status, error) => {
    const g = google({ send: refusal(status, error) })
    expect(await fcmSender(readServiceAccount(keyFile()), g.network).send(DEVICE, MESSAGE)).toEqual({ outcome: 'unregistered' })
  })

  it.each([
    ['a message FCM cannot read', 400, { code: 400, message: 'Invalid JSON payload received. Unknown name "tokens"', status: 'INVALID_ARGUMENT' }, 'FCM answered HTTP 400 INVALID_ARGUMENT'],
    ['a device of another Firebase project', 403, { code: 403, message: 'SenderId mismatch', status: 'PERMISSION_DENIED', details: [{ '@type': FCM_ERROR, 'errorCode': 'SENDER_ID_MISMATCH' }] }, 'FCM answered HTTP 403 SENDER_ID_MISMATCH'],
    ['a project out of quota', 429, { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': FCM_ERROR, 'errorCode': 'QUOTA_EXCEEDED' }] }, 'FCM answered HTTP 429 QUOTA_EXCEEDED'],
    ['FCM being overloaded', 503, { code: 503, message: 'The service is currently unavailable.', status: 'UNAVAILABLE', details: [{ '@type': FCM_ERROR, 'errorCode': 'UNAVAILABLE' }] }, 'FCM answered HTTP 503 UNAVAILABLE'],
  ])('asks for another try over %s, and keeps the device', async (_what, status, error, reason) => {
    const g = google({ send: refusal(status, error) })
    expect(await fcmSender(readServiceAccount(keyFile()), g.network).send(DEVICE, MESSAGE)).toEqual({ outcome: 'retry', reason })
  })

  it('asks for another try over an answer it cannot read', async () => {
    const g = google({ send: () => new Response('<html>Bad gateway</html>', { status: 502 }) })
    expect(await fcmSender(readServiceAccount(keyFile()), g.network).send(DEVICE, MESSAGE)).toEqual({ outcome: 'retry', reason: 'FCM answered HTTP 502 unknown' })
  })

  it('fails when FCM turns the access token away, and gets a new one for the next send', async () => {
    const g = google({ send: refusal(401, { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' }) })
    const sender = fcmSender(readServiceAccount(keyFile()), g.network, () => START)

    await expect(sender.send(DEVICE, MESSAGE)).rejects.toThrow('FCM refused the access token: UNAUTHENTICATED')

    g.answers.send = undefined
    expect(await sender.send(DEVICE, MESSAGE)).toEqual({ outcome: 'sent' })
    expect(bearers(g.sends())).toEqual(['Bearer access-1', 'Bearer access-2'])
  })

  it('fails when Google cannot be reached', async () => {
    const network = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))
    await expect(fcmSender(readServiceAccount(keyFile()), network).send(DEVICE, MESSAGE)).rejects.toThrow('fetch failed')
  })
})

it('verifies credentials without sending a device notification', async () => {
  const fake = google()
  await fcmSender(readServiceAccount(keyFile()), fake.network).verify()
  expect(fake.tokenRequests()).toHaveLength(1)
  expect(fake.sends()).toHaveLength(0)
})
