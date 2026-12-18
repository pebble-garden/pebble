import { vi } from 'vitest'
import { SaveSettingsSchema, type SaveSettings, type Settings, type SettingsValues } from '../../../shared/settings'

/** What someone who has saved nothing has. */
export const defaultSettings: SettingsValues = {
  notifications: true, availability: true, discoverable: true, location: false,
  messages: false, matches: false, friendsDiscovery: true, datingDiscovery: true,
}

/** A refusal in the API's format. */
export const refusal = (status: number, code: string, message: string, headers?: HeadersInit) =>
  Response.json({ error: { code, message } }, { status, headers })

/**
 * A stand-in for `/api/settings` behind `fetch`. It keeps what is saved and checks revisions the
 * way the API does; `onRead` and `onWrite` answer in its place when set.
 */
export function settingsApi() {
  const state = {
    stored: { revision: 0, settings: defaultSettings } as Settings,
    onRead: null as (() => Promise<Response>) | null,
    onWrite: null as ((draft: SaveSettings) => Promise<Response>) | null,
    calls: [] as { method: string; init: RequestInit; body: SaveSettings | null }[],
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(input) !== '/api/settings') throw new Error(`Unexpected request to ${String(input)}`)
    const method = init.method ?? 'GET'
    const body = init.body ? SaveSettingsSchema.parse(JSON.parse(String(init.body))) : null
    state.calls.push({ method, init, body })
    if (method === 'GET') return state.onRead ? state.onRead() : Response.json(state.stored)
    if (state.onWrite) return state.onWrite(body!)
    if (body!.expectedRevision !== state.stored.revision) return refusal(409, 'revision_conflict', 'This changed since you loaded it.')
    state.stored = { revision: state.stored.revision + 1, settings: body!.settings }
    return Response.json(state.stored)
  }))
  return {
    state,
    gets: () => state.calls.filter(call => call.method === 'GET'),
    puts: () => state.calls.filter(call => call.method === 'PUT'),
  }
}

/** A response the test gives when it chooses to. */
export function deferredResponse() {
  let resolve!: (value: Response) => void
  return { promise: new Promise<Response>(done => { resolve = done }), resolve }
}
