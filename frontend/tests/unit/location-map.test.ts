import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A stand-in for MapLibre with a flat world: `scale` pixels to a degree, 100 km to a degree, and
// the centre in the middle of a 400 by 300 pixel element.
const library = (() => {
  type Listener = (event: Record<string, unknown>) => void
  const METERS_PER_DEGREE = 100_000
  const position = (lng: number, lat: number) => ({
    lng, lat,
    wrap: () => position(((lng + 180) % 360 + 360) % 360 - 180, lat),
    distanceTo: (other: { lng: number; lat: number }) => Math.hypot(other.lng - lng, other.lat - lat) * METERS_PER_DEGREE,
  })
  class FakeMap {
    listeners = new Map<string, Set<Listener>>()
    center: { lng: number; lat: number }
    scale = 100
    removed = false
    controls: unknown[] = []
    touchZoomRotate = { disableRotation: vi.fn() }
    keyboard = { disableRotation: vi.fn() }
    jumpTo = vi.fn((options: { center: [number, number] }) => {
      this.center = { lng: options.center[0], lat: options.center[1] }
      this.fire('move'); this.fire('moveend')
    })
    panTo = vi.fn()
    constructor(readonly options: Record<string, unknown>) {
      if (state.unsupported) throw new Error('No WebGL 2 context')
      const [lng, lat] = options.center as [number, number]
      this.center = { lng, lat }
      state.maps.push(this)
    }
    on(type: string, listener: Listener) {
      const listeners = this.listeners.get(type) ?? new Set()
      this.listeners.set(type, listeners.add(listener))
      return { unsubscribe: () => { listeners.delete(listener) } }
    }
    once(type: string, listener: Listener) {
      const subscription = this.on(type, event => { subscription.unsubscribe(); listener(event) })
    }
    fire(type: string, event: Record<string, unknown> = {}) { for (const listener of [...this.listeners.get(type) ?? []]) listener(event) }
    getCenter() { return position(this.center.lng, this.center.lat) }
    project(point: { lng: number; lat: number }) { return { x: 200 + (point.lng - this.center.lng) * this.scale, y: 150 - (point.lat - this.center.lat) * this.scale } }
    unproject([x, y]: [number, number]) { return position(this.center.lng + (x - 200) / this.scale, this.center.lat - (y - 150) / this.scale) }
    addControl(control: unknown, position?: string) { this.controls.push({ control, position }) }
    remove() { this.removed = true }
    /** The user drags the map to a new centre and lets go. */
    drag(lng: number, lat: number) {
      const originalEvent = new MouseEvent('mousemove')
      this.center = { lng, lat }
      this.fire('move', { originalEvent }); this.fire('move', { originalEvent }); this.fire('moveend', { originalEvent })
    }
  }
  class NavigationControl { constructor(readonly options: unknown) {} }
  const state = { maps: [] as FakeMap[], unsupported: false }
  return { state, FakeMap, NavigationControl }
})()
const LIBRARY = '../../src/features/matchmaking/maplibre'

const UNAVAILABLE = 'The map could not load. Check your connection and try again.'
const campus = { latitude: 40.91, longitude: -73.12 }

function element() {
  const element = document.createElement('div')
  Object.defineProperties(element, { clientWidth: { value: 400 }, clientHeight: { value: 300 } })
  return element
}
/** Starts a mount and waits until the map exists and waits for its style. */
async function begin(options: { signal?: AbortSignal; radiusMiles?: number } = {}) {
  const { mountSearchMap } = await import('../../src/features/matchmaking/location-map')
  const onMoving = vi.fn(), onMove = vi.fn(), container = element()
  const mounting = mountSearchMap(container, { center: campus, zoom: 10, radiusMiles: 15, onMoving, onMove, ...options })
  mounting.catch(() => {})
  await vi.waitFor(() => expect(library.state.maps).toHaveLength(1))
  return { mounting, map: library.state.maps[0]!, container, onMoving, onMove }
}
async function mount(options: { radiusMiles?: number } = {}) {
  const started = await begin(options)
  started.map.fire('style.load')
  return { ...started, mounted: await started.mounting }
}

beforeEach(() => {
  Object.assign(library.state, { maps: [], unsupported: false })
  vi.resetModules()
  vi.doMock(LIBRARY, () => ({ Map: library.FakeMap, NavigationControl: library.NavigationControl }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it('fetches the map library only once a map is mounted', async () => {
  const load = vi.fn(() => ({ Map: library.FakeMap, NavigationControl: library.NavigationControl }))
  vi.doMock(LIBRARY, load)
  await import('../../src/features/matchmaking/location-map')
  expect(load).not.toHaveBeenCalled()
  await mount()
  expect(load).toHaveBeenCalledTimes(1)
})

it('shows a flat, north-up map with its credits written out and resolves when the style has arrived', async () => {
  const { mounting, map, container } = await begin()
  let settled = false
  void mounting.then(() => { settled = true })
  await Promise.resolve()
  expect(settled).toBe(false)
  map.fire('style.load')
  await mounting
  expect(map.options).toMatchObject({
    container, style: 'https://tiles.openfreemap.org/styles/liberty', center: [-73.12, 40.91], zoom: 10,
    attributionControl: { compact: false }, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
    scrollZoom: { around: 'center' }, touchZoomRotate: { around: 'center' },
  })
  expect(map.touchZoomRotate.disableRotation).toHaveBeenCalled()
  expect(map.keyboard.disableRotation).toHaveBeenCalled()
  expect(map.controls).toEqual([{ control: expect.objectContaining({ options: { showCompass: false } }), position: 'bottom-right' }])
})

it.each([['https://maps.example/style.json', 'https://maps.example/style.json'], ['', 'https://tiles.openfreemap.org/styles/liberty']])('takes the style from VITE_MAP_STYLE_URL (%j)', async (configured, used) => {
  vi.stubEnv('VITE_MAP_STYLE_URL', configured)
  const { map } = await mount()
  expect(map.options.style).toBe(used)
})

it('leaves points of interest out of the style', async () => {
  const { map } = await mount()
  const transformStyle = map.options.transformStyle as (previous: undefined, style: { layers: object[] }) => { layers: object[] }
  const layers = [{ id: 'background', type: 'background' }, { id: 'place', 'source-layer': 'place' }, { id: 'poi_transit', 'source-layer': 'poi' }]
  expect(transformStyle(undefined, { layers }).layers).toEqual(layers.slice(0, 2))
})

it('reports a move of the user once it starts and where it came to rest', async () => {
  const { map, onMoving, onMove } = await mount()
  map.drag(-73.5, 40.7)
  expect(onMoving).toHaveBeenCalledTimes(1)
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ latitude: 40.7, longitude: -73.5 })
  map.drag(-74, 40.6)
  expect(onMoving).toHaveBeenCalledTimes(2)
  expect(onMove).toHaveBeenLastCalledWith({ latitude: 40.6, longitude: -74 })
})

it('reports a place past the date line by its longitude within 180 degrees', async () => {
  const { map, onMove } = await mount()
  map.drag(190, 40)
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ latitude: 40, longitude: -170 })
})

it('reports nothing for a zoom that keeps the place under the pin, nor for a move the user did not make', async () => {
  const { map, onMoving, onMove } = await mount()
  const originalEvent = new WheelEvent('wheel')
  map.scale = 400
  map.fire('move', { originalEvent }); map.fire('moveend', { originalEvent })
  // Less than a pixel away is the same place.
  map.center = { lng: -73.12 + 0.5 / map.scale, lat: 40.91 }
  map.fire('move', { originalEvent }); map.fire('moveend', { originalEvent })
  map.center = { lng: -80, lat: 35 }
  map.fire('move'); map.fire('moveend')
  expect(onMoving).not.toHaveBeenCalled()
  expect(onMove).not.toHaveBeenCalled()
})

it('centres on a chosen place without reporting it, and ends a move it interrupts unreported', async () => {
  const { map, mounted, onMoving, onMove } = await mount()
  const originalEvent = new TouchEvent('touchmove')
  map.center = { lng: -73.6, lat: 40.8 }
  map.fire('move', { originalEvent })
  expect(onMoving).toHaveBeenCalledTimes(1)
  // MapLibre ends the move under way when the camera jumps.
  map.jumpTo.mockImplementationOnce(options => { map.fire('moveend', { originalEvent }); map.center = { lng: options.center[0], lat: options.center[1] }; map.fire('move'); map.fire('moveend') })
  mounted.setCenter({ latitude: 40.67, longitude: -73.98 })
  expect(map.jumpTo).toHaveBeenCalledExactlyOnceWith({ center: [-73.98, 40.67], zoom: 11 })
  expect(onMove).not.toHaveBeenCalled()
  // The chosen place is where the next move starts from.
  map.fire('move', { originalEvent }); map.fire('moveend', { originalEvent })
  expect(onMoving).toHaveBeenCalledTimes(1)
  map.drag(-73.9, 40.7)
  expect(onMoving).toHaveBeenCalledTimes(2)
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ latitude: 40.7, longitude: -73.9 })
})

it('brings a clicked place under the pin as a move of the user', async () => {
  const { map } = await mount()
  const originalEvent = new MouseEvent('click'), lngLat = { lng: -73.2, lat: 40.95 }
  map.fire('click', { lngLat, originalEvent })
  expect(map.panTo).toHaveBeenCalledExactlyOnceWith(lngLat, undefined, { originalEvent })
})

it('draws the search radius around the pin to the scale of the map', async () => {
  // 100 pixels to a degree of 100 km: a kilometre a pixel, so 15 miles are 24.14 pixels.
  const { map, container } = await mount()
  const circle = container.querySelector<HTMLElement>('.location-map-radius')!
  expect(circle.classList.contains('covering')).toBe(false)
  expect(parseFloat(circle.style.width)).toBeCloseTo(2 * 15 * 1.609344, 5)
  expect(circle.style.height).toBe(circle.style.width)
  // Zoomed in to a metre a pixel the circle reaches past the corners of the map.
  map.scale = 100_000
  map.fire('move')
  expect(circle.classList.contains('covering')).toBe(true)
  expect(circle.style.width).toBe('')
  map.scale = 1000
  map.fire('resize')
  expect(circle.classList.contains('covering')).toBe(false)
  expect(parseFloat(circle.style.width)).toBeCloseTo(20 * 15 * 1.609344, 4)
})

it('removes the map and its circle when destroyed, once', async () => {
  const { map, mounted, container } = await mount()
  mounted.destroy()
  expect(map.removed).toBe(true)
  expect(container.querySelector('.location-map-radius')).toBeNull()
  map.removed = false
  mounted.destroy()
  mounted.setCenter(campus)
  expect(map.removed).toBe(false)
  expect(map.jumpTo).not.toHaveBeenCalled()
})

it('fails with a message for the user when the style cannot be loaded, and leaves nothing behind', async () => {
  const { mounting, map, container } = await begin()
  map.fire('error', { error: new Error('Failed to fetch') })
  await expect(mounting).rejects.toThrow(UNAVAILABLE)
  expect(map.removed).toBe(true)
  expect(container.childElementCount).toBe(0)
})

it('does not fail for an error after the style has arrived', async () => {
  const { map, mounted } = await mount()
  map.fire('error', { error: new Error('A tile failed') })
  expect(map.removed).toBe(false)
  mounted.destroy()
})

it('fails with a message for the user when the library cannot be fetched', async () => {
  vi.doMock(LIBRARY, () => { throw new Error('The chunk could not be fetched') })
  const { mountSearchMap } = await import('../../src/features/matchmaking/location-map')
  await expect(mountSearchMap(element(), { center: campus, zoom: 10, radiusMiles: 15, onMoving: vi.fn(), onMove: vi.fn() })).rejects.toThrow(UNAVAILABLE)
})

it('fails with its own message where the device cannot draw the map', async () => {
  library.state.unsupported = true
  const { mountSearchMap } = await import('../../src/features/matchmaking/location-map')
  await expect(mountSearchMap(element(), { center: campus, zoom: 10, radiusMiles: 15, onMoving: vi.fn(), onMove: vi.fn() })).rejects.toThrow('The map cannot be shown on this device.')
})

it('gives up on a style that takes too long', async () => {
  vi.useFakeTimers()
  const { mounting, map } = await begin()
  await vi.advanceTimersByTimeAsync(14_000)
  expect(map.removed).toBe(false)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(mounting).rejects.toThrow(UNAVAILABLE)
  expect(map.removed).toBe(true)
})

it('makes no map when the sheet closes before the library has arrived', async () => {
  const { mountSearchMap } = await import('../../src/features/matchmaking/location-map')
  const controller = new AbortController()
  const mounting = mountSearchMap(element(), { center: campus, zoom: 10, radiusMiles: 15, onMoving: vi.fn(), onMove: vi.fn(), signal: controller.signal })
  controller.abort()
  await expect(mounting).rejects.toMatchObject({ name: 'AbortError' })
  await expect(mountSearchMap(element(), { center: campus, zoom: 10, radiusMiles: 15, onMoving: vi.fn(), onMove: vi.fn(), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(library.state.maps).toHaveLength(0)
})

it('removes the map in the moment the sheet closes while the style is loading', async () => {
  const controller = new AbortController()
  const { mounting, map, container } = await begin({ signal: controller.signal })
  controller.abort()
  expect(map.removed).toBe(true)
  expect(container.childElementCount).toBe(0)
  await expect(mounting).rejects.toMatchObject({ name: 'AbortError' })
})
