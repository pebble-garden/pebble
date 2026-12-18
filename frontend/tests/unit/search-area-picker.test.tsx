import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Point, SearchLocation } from '../../../shared/search-locations'
import { CurrentContext } from '../../src/ui/current'
import { ModalLayerContext } from '../../src/ui/modal-layer'
import { LocationPicker } from '../../src/ui/SearchAreaPicker'

type MapOptions = { center: Point; zoom: number; radiusMiles: number; onMoving: () => void; onMove: (center: Point) => void; signal: AbortSignal }
const settings = vi.hoisted(() => ({ settings: { location: false }, save: vi.fn<(changes: Record<string, unknown>) => Promise<boolean>>(async () => true) }))
vi.mock('../../src/features/account/useSettings', () => ({ useSettings: () => settings }))
const map = vi.hoisted(() => ({
  mounts: [] as { options: unknown; setCenter: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }[],
  failure: null as Error | null,
}))
vi.mock('../../src/features/matchmaking/location-map', () => ({
  mountSearchMap: async (_element: HTMLElement, options: unknown) => {
    if (map.failure) throw map.failure
    const mounted = { options, setCenter: vi.fn(), destroy: vi.fn() }
    map.mounts.push(mounted)
    return mounted
  },
}))
vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))
const device = vi.hoisted(() => ({ position: { coords: { latitude: 40.9151, longitude: -73.1243, accuracy: 40 }, timestamp: 0 } }))
vi.mock('../../src/platform/location', () => ({
  deviceLocationAvailable: () => true,
  requestDeviceLocation: async (onGranted: () => Promise<void>) => { await onGranted(); return { ...device.position, timestamp: Date.now() } },
}))

const SAVED_ID = '3f0e7c7e-52f4-4f0c-9d55-0d6b3f6f7a11', CREATED_ID = '6d2c1b9a-0f4e-4a7b-8c3d-2e1f0a9b8c7d'
const campus = { latitude: 40.9126, longitude: -73.1234 }, parkSlope = { latitude: 40.6710, longitude: -73.9814 }
const saved = { id: SAVED_ID, mode: 'friends', origin: 'map-pin', areaLabel: 'Stony Brook, NY', center: campus, expiresAt: null, usable: true }
const places = [
  { description: 'Park Slope, Brooklyn, NY', areaLabel: 'Park Slope, NY', center: parkSlope },
  { description: 'Park Ridge, Bergen, NJ', areaLabel: 'Park Ridge, NJ', center: { latitude: 41.0376, longitude: -74.0407 } },
]
const refusal = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status })

// What the API answers, and what it was asked.
const api = {
  saved: () => Response.json(saved),
  named: (): Response | Promise<Response> => Response.json({ areaLabel: 'Stony Brook, NY' }),
  requests: [] as { method: string; url: string; body: Record<string, unknown> | undefined }[],
}
const asked = (url: string) => api.requests.filter(request => request.url === url)
const current = { session: { user: { id: 'user-1', email: 'pat@example.test' }, access_token: 'user-1' }, busy: false, available: true }

beforeEach(() => {
  Object.assign(api, { saved: () => Response.json(saved), named: () => Response.json({ areaLabel: 'Stony Brook, NY' }), requests: [] })
  Object.assign(map, { mounts: [], failure: null })
  settings.save.mockClear()
  vi.stubGlobal('fetch', vi.fn(async (url: string, request: RequestInit) => {
    const body = request.body === undefined ? undefined : JSON.parse(String(request.body)) as Record<string, unknown>
    api.requests.push({ method: request.method!, url, body })
    if (url === `/api/locations/${SAVED_ID}`) return api.saved()
    if (url === '/api/locations/geocode') return Response.json({ places })
    if (url === '/api/locations/reverse-geocode') return api.named()
    if (url === '/api/locations') return Response.json({ id: CREATED_ID, mode: body!.mode, origin: body!.origin, areaLabel: body!.areaLabel, center: body!.center, expiresAt: null, usable: true }, { status: 201 })
    throw new Error(`Unexpected request to ${url}`)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Picker(props: Partial<ComponentProps<typeof LocationPicker>>) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  return <CurrentContext.Provider value={current as never}>
    <ModalLayerContext.Provider value={{ host, activate: () => () => {} }}>
      <LocationPicker mode="friends" value={null} radiusMiles={15} save={async () => true} {...props}/>
      <div ref={setHost}/>
    </ModalLayerContext.Provider>
  </CurrentContext.Provider>
}
/** Opens the sheet and waits for its map. */
async function open(props: Partial<ComponentProps<typeof LocationPicker>> = {}) {
  render(<Picker {...props}/>)
  fireEvent.click(await screen.findByRole('button', { name: /Search area/ }))
  await waitFor(() => expect(map.mounts).toHaveLength(1))
  await waitFor(() => expect(screen.getByRole('combobox')).toHaveProperty('disabled', false))
  return map.mounts[0]!.options as MapOptions
}
/** What the preferences do with the chosen area: `saved` is whether they kept it. */
const saving = (saved: boolean) => vi.fn<(location: SearchLocation) => Promise<boolean>>(async () => saved)
const confirmButton = () => screen.getByRole('button', { name: 'Set search area' })
const chosen = () => document.querySelector('.location-chosen')!.textContent

it('shows the saved area on its row and opens the map on it, with nothing to confirm yet', async () => {
  const options = await open({ value: { id: SAVED_ID, areaLabel: 'Stony Brook, NY' }, radiusMiles: 25 })
  expect(screen.getByRole('button', { name: /Search area/ }).textContent).toContain('Stony Brook, NY')
  expect(asked(`/api/locations/${SAVED_ID}`)).toEqual([{ method: 'GET', url: `/api/locations/${SAVED_ID}`, body: undefined }])
  expect(options).toMatchObject({ center: campus, zoom: 10, radiusMiles: 25 })
  expect(chosen()).toBe('Stony Brook, NY')
  expect(confirmButton()).toHaveProperty('disabled', true)
})

it('opens over the whole country when no area is saved, and says so when the saved one cannot be read', async () => {
  const options = await open()
  expect(options).toMatchObject({ center: { latitude: 39.5, longitude: -98.35 }, zoom: 3 })
  expect(api.requests).toEqual([])
  expect(screen.getByRole('button', { name: /Search area/ }).textContent).toContain('Choose an area')
  cleanup(); map.mounts = []

  api.saved = () => refusal(404, 'not_found', 'Not found.')
  expect(await open({ value: { id: SAVED_ID, areaLabel: 'Stony Brook, NY' } })).toMatchObject({ center: { latitude: 39.5, longitude: -98.35 }, zoom: 3 })
  expect(screen.getByRole('alert').textContent).toBe('Your previous area could not be loaded. Search for an area to confirm it again.')
  expect(chosen()).toBe('Choose an area')
  expect(screen.queryByRole('button', { name: 'Retry map' })).toBeNull()
})

it('names the place the map came to rest on and saves it as a pin', async () => {
  const save = saving(true)
  const options = await open({ save })
  options.onMoving()
  await waitFor(() => expect(chosen()).toBe('Finding area…'))
  expect(confirmButton()).toHaveProperty('disabled', true)
  options.onMove(campus)
  await waitFor(() => expect(chosen()).toBe('Stony Brook, NY'))
  expect(asked('/api/locations/reverse-geocode')).toEqual([{ method: 'POST', url: '/api/locations/reverse-geocode', body: { center: campus } }])

  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  const [created] = asked('/api/locations')
  expect(created!.body).toEqual({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), mode: 'friends', origin: 'map-pin', center: campus, areaLabel: 'Stony Brook, NY' })
  expect(save).toHaveBeenCalledWith({ id: CREATED_ID, mode: 'friends', origin: 'map-pin', areaLabel: 'Stony Brook, NY', center: campus, expiresAt: null, usable: true })
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Choose search area' })).toBeNull())
})

it('names only the last place of a map that kept moving', async () => {
  const options = await open()
  options.onMoving(); options.onMove(parkSlope)
  options.onMoving(); options.onMove(campus)
  await waitFor(() => expect(chosen()).toBe('Stony Brook, NY'))
  expect(asked('/api/locations/reverse-geocode').map(request => request.body)).toEqual([{ center: campus }])
})

it('drops the answer about a place the user has moved on from', async () => {
  let answerFirst!: (response: Response) => void
  const answers = [new Promise<Response>(resolve => { answerFirst = resolve }), Response.json({ areaLabel: 'Park Slope, NY' })]
  api.named = () => answers.shift()!
  const save = saving(true)
  const options = await open({ save })
  options.onMoving(); options.onMove(campus)
  await waitFor(() => expect(asked('/api/locations/reverse-geocode')).toHaveLength(1))
  options.onMoving(); options.onMove(parkSlope)
  await waitFor(() => expect(chosen()).toBe('Park Slope, NY'))
  answerFirst(Response.json({ areaLabel: 'Stony Brook, NY' }))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(chosen()).toBe('Park Slope, NY')
  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(asked('/api/locations')[0]!.body).toMatchObject({ center: parkSlope, areaLabel: 'Park Slope, NY' })
})

it('offers the places found for what was typed and takes the chosen one without another lookup', async () => {
  const save = saving(true)
  await open({ mode: 'dating', save })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: ' park ' } })
  expect(await screen.findAllByRole('option')).toHaveLength(2)
  expect(asked('/api/locations/geocode')).toEqual([{ method: 'POST', url: '/api/locations/geocode', body: { query: 'park' } }])
  fireEvent.click(screen.getByRole('button', { name: 'Park Slope, Brooklyn, NY' }))
  expect(chosen()).toBe('Park Slope, NY')
  expect(map.mounts[0]!.setCenter).toHaveBeenCalledExactlyOnceWith(parkSlope)
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(screen.getByRole('combobox')).toHaveProperty('value', '')

  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(asked('/api/locations')[0]!.body).toMatchObject({ mode: 'dating', origin: 'place-search', center: parkSlope, areaLabel: 'Park Slope, NY' })
  expect(asked('/api/locations/reverse-geocode')).toEqual([])
})

it('confirms a pick again under the same request id after a save that failed', async () => {
  const save = saving(false)
  const options = await open({ save })
  options.onMoving(); options.onMove(campus)
  await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false))
  fireEvent.click(confirmButton())
  expect((await screen.findByRole('alert')).textContent).toBe('The save could not be confirmed. Go back and reload saved preferences before trying again.')
  expect(screen.getByRole('region', { name: 'Choose search area' })).toBeTruthy()
  save.mockResolvedValue(true)
  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  const [first, second] = asked('/api/locations')
  expect(second!.body).toEqual(first!.body)
})

it('shows the API\'s words for a place it will not name, and offers nothing to confirm', async () => {
  api.named = () => refusal(400, 'outside_united_states', 'Choose an area in the United States.')
  const options = await open()
  options.onMoving(); options.onMove({ latitude: 43.65, longitude: -79.38 })
  expect((await screen.findByRole('alert')).textContent).toBe('Choose an area in the United States.')
  expect(chosen()).toBe('Choose an area')
  expect(confirmButton()).toHaveProperty('disabled', true)
})

it('shows why a chosen area was not recorded', async () => {
  const save = saving(true)
  const options = await open({ save })
  options.onMoving(); options.onMove(campus)
  await waitFor(() => expect(confirmButton()).toHaveProperty('disabled', false))
  vi.mocked(fetch).mockResolvedValueOnce(refusal(429, 'location_limit', 'Location lookup limit reached. Try again later.'))
  fireEvent.click(confirmButton())
  expect((await screen.findByRole('alert')).textContent).toBe('Location lookup limit reached. Try again later.')
  expect(save).not.toHaveBeenCalled()
  expect(confirmButton()).toHaveProperty('disabled', false)
})

it('starts from the device\'s position once the location setting is on', async () => {
  const save = saving(true)
  await open({ save })
  fireEvent.click(screen.getByRole('button', { name: 'Use my current location' }))
  await waitFor(() => expect(chosen()).toBe('Stony Brook, NY'))
  const position = { latitude: 40.9151, longitude: -73.1243 }
  expect(settings.save).toHaveBeenCalledExactlyOnceWith({ location: true })
  expect(asked('/api/locations/reverse-geocode').map(request => request.body)).toEqual([{ center: position }])
  expect(map.mounts[0]!.setCenter).toHaveBeenCalledExactlyOnceWith(position)
  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(asked('/api/locations')[0]!.body).toMatchObject({ origin: 'device-assisted', center: position })
})

it('refuses a device position that is too vague', async () => {
  await open()
  device.position.coords.accuracy = 5000
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Use my current location' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Your location is too imprecise. Search for an area or move the map instead.')
    expect(api.requests).toEqual([])
  } finally { device.position.coords.accuracy = 40 }
})

it('says why the map did not load and mounts it again on Retry map', async () => {
  map.failure = new Error('The map could not load. Check your connection and try again.')
  render(<Picker/>)
  fireEvent.click(await screen.findByRole('button', { name: /Search area/ }))
  expect((await screen.findByRole('alert')).textContent).toBe('The map could not load. Check your connection and try again.')
  expect(screen.queryByText('Loading map…')).toBeNull()
  map.failure = null
  fireEvent.click(screen.getByRole('button', { name: 'Retry map' }))
  expect(screen.getByRole('combobox')).toHaveProperty('disabled', true)
  await waitFor(() => expect(map.mounts).toHaveLength(1))
  await waitFor(() => expect(screen.getByRole('combobox')).toHaveProperty('disabled', false))
  expect(map.mounts[0]!.setCenter).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry map' })).toBeNull()
})

it('still finds and saves an area by name or by the device\'s position when the map cannot be shown', async () => {
  map.failure = new Error('The map cannot be shown on this device.')
  const save = saving(true)
  render(<Picker save={save}/>)
  fireEvent.click(await screen.findByRole('button', { name: /Search area/ }))
  expect((await screen.findByRole('alert')).textContent).toBe('The map cannot be shown on this device.')
  expect(confirmButton()).toHaveProperty('disabled', true)

  fireEvent.click(screen.getByRole('button', { name: 'Use my current location' }))
  await waitFor(() => expect(chosen()).toBe('Stony Brook, NY'))
  expect(confirmButton()).toHaveProperty('disabled', false)

  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'park' } })
  expect(confirmButton()).toHaveProperty('disabled', true)
  fireEvent.click(await screen.findByRole('button', { name: 'Park Slope, Brooklyn, NY' }))
  expect(chosen()).toBe('Park Slope, NY')
  expect(screen.getByRole('button', { name: 'Retry map' })).toBeTruthy()
  fireEvent.click(confirmButton())
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(asked('/api/locations')[0]!.body).toMatchObject({ origin: 'place-search', center: parkSlope, areaLabel: 'Park Slope, NY' })
})

it('opens a map that loads on Retry at the area picked without it', async () => {
  map.failure = new Error('The map could not load. Check your connection and try again.')
  render(<Picker/>)
  fireEvent.click(await screen.findByRole('button', { name: /Search area/ }))
  await screen.findByRole('alert')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'park' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Park Slope, Brooklyn, NY' }))
  map.failure = null
  fireEvent.click(screen.getByRole('button', { name: 'Retry map' }))
  expect(confirmButton()).toHaveProperty('disabled', true)
  await waitFor(() => expect(map.mounts).toHaveLength(1))
  await waitFor(() => expect(map.mounts[0]!.setCenter).toHaveBeenCalledExactlyOnceWith(parkSlope))
  expect(chosen()).toBe('Park Slope, NY')
  expect(confirmButton()).toHaveProperty('disabled', false)
})

it('removes the map when the sheet is closed', async () => {
  const onClose = vi.fn()
  await open({ onClose })
  fireEvent.click(screen.getByRole('button', { name: 'Back to preferences' }))
  expect(screen.queryByRole('region', { name: 'Choose search area' })).toBeNull()
  expect(map.mounts[0]!.destroy).toHaveBeenCalled()
  expect((map.mounts[0]!.options as MapOptions).signal.aborted).toBe(true)
  expect(onClose).toHaveBeenCalledTimes(1)
})
