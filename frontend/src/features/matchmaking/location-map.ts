import type { Map as MapLibreMap } from 'maplibre-gl'
import type { Point } from '../../../../shared/search-locations'

// The map of the area picker: a MapLibre map under a pin that stays in the middle. The user
// chooses a place by moving the map under the pin.

// The style names its tiles, fonts and icons, and its tile source carries the credits that the
// map shows in its corner. An empty value, which is what a build without the setting passes,
// means the default.
const STYLE_URL = (import.meta.env.VITE_MAP_STYLE_URL as string | undefined) || 'https://tiles.openfreemap.org/styles/liberty'

/** How long the map may take to appear, from the request for the library to the arrival of its style. */
const LOAD_TIMEOUT_MS = 15_000

/** MapLibre's zoom levels are one lower than those of maps with 256-pixel tiles: 11 shows a town and its surroundings. */
const CHOSEN_AREA_ZOOM = 11

const METERS_PER_MILE = 1609.344

const UNAVAILABLE = 'The map could not load. Check your connection and try again.'
const UNSUPPORTED = 'The map cannot be shown on this device.'

export type SearchMap = {
  /**
   * Puts `center` under the pin, close enough to show its surroundings. Nothing is reported for
   * it, and a move of the user's that it interrupts ends without its `onMove`.
   */
  setCenter: (center: Point) => void
  destroy: () => void
}

type Options = {
  center: Point
  zoom: number
  /** The search radius, drawn as a circle around the pin. */
  radiusMiles: number
  /** The user has started to move the map to another place. `onMove` follows when it comes to rest. */
  onMoving: () => void
  /** The map has come to rest with `center` under the pin, after the user moved it. */
  onMove: (center: Point) => void
  /** Aborting it cancels a mount that has not finished. */
  signal?: AbortSignal
}

/**
 * Shows the map in `element`. Resolves when the map can be used, which is before its tiles have
 * all arrived. Rejects with a message for the user when the map cannot be shown, and with an
 * `AbortError` when `signal` aborts first.
 */
export async function mountSearchMap(element: HTMLElement, options: Options): Promise<SearchMap> {
  const { signal } = options
  const closed = () => new DOMException('Map closed', 'AbortError')
  if (signal?.aborted) throw closed()

  let map: MapLibreMap | undefined
  const circle = document.createElement('div')
  circle.className = 'location-map-radius'
  let destroyed = false
  const destroy = () => {
    if (destroyed) return
    destroyed = true
    map?.remove()
    circle.remove()
  }

  // The wait ends early when the sheet closes or the time is up. The map is removed in that same
  // moment: the element may be given to another map right after.
  let stop: (failure: Error) => void = () => {}
  const stopped = new Promise<never>((_, reject) => { stop = failure => { destroy(); reject(failure) } })
  const timer = setTimeout(() => stop(new Error(UNAVAILABLE)), LOAD_TIMEOUT_MS)
  const abort = () => stop(closed())
  signal?.addEventListener('abort', abort)

  try {
    const maplibre = await Promise.race([import('./maplibre').catch(() => { throw new Error(UNAVAILABLE) }), stopped])
    try {
      map = new maplibre.Map({
        container: element,
        style: STYLE_URL,
        center: [options.center.longitude, options.center.latitude],
        zoom: options.zoom,
        // The credits stay written out at every width instead of folding into a button.
        attributionControl: { compact: false },
        // North stays up and the view stays flat, so the circle around the pin is true.
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        maxPitch: 0,
        // Zooming keeps the place under the pin where it is.
        scrollZoom: { around: 'center' },
        touchZoomRotate: { around: 'center' },
        locale: { 'Map.Title': 'Choose search area on map' },
        // Shops, stations and other points of interest are left out: the picker is about towns
        // and neighbourhoods.
        transformStyle: (_previous, style) => ({ ...style, layers: style.layers.filter(layer => !('source-layer' in layer) || layer['source-layer'] !== 'poi') }),
      })
    } catch {
      // The library needs WebGL 2 and throws where there is none.
      throw new Error(UNSUPPORTED)
    }
    const shown = map
    shown.touchZoomRotate.disableRotation()
    shown.keyboard.disableRotation()
    // The zoom buttons sit in the lower right corner, above the credits.
    shown.addControl(new maplibre.NavigationControl({ showCompass: false }), 'bottom-right')
    element.append(circle)

    const radiusMeters = options.radiusMiles * METERS_PER_MILE
    const drawCircle = () => {
      const center = shown.getCenter(), middle = shown.project(center)
      const metersPerPixel = center.distanceTo(shown.unproject([middle.x + 100, middle.y])) / 100
      const radius = radiusMeters / metersPerPixel
      // A circle that reaches past every corner of the map is drawn as a tint over all of it.
      const covering = !(radius < Math.hypot(element.clientWidth, element.clientHeight) / 2)
      circle.classList.toggle('covering', covering)
      circle.style.width = circle.style.height = covering ? '' : `${2 * radius}px`
    }
    drawCircle()

    // `settled` is where the map last came to rest for the picker: where it started, the last
    // place reported through `onMove`, or the last one given to `setCenter`.
    let settled = shown.getCenter(), reported = false
    const awayFromSettled = () => {
      const from = shown.project(settled), to = shown.project(shown.getCenter())
      return Math.hypot(to.x - from.x, to.y - from.y) >= 1
    }
    shown.on('resize', drawCircle)
    // An event of the user's doing carries the browser event behind it. A zoom that leaves the
    // same place under the pin is no move.
    shown.on('move', event => {
      drawCircle()
      if (!event.originalEvent || reported || !awayFromSettled()) return
      reported = true
      options.onMoving()
    })
    shown.on('moveend', event => {
      if (!event.originalEvent || !reported) return
      reported = false
      settled = shown.getCenter()
      // A map dragged around the world counts its longitude past 180 degrees.
      const longitude = Math.abs(settled.lng) > 180 ? settled.wrap().lng : settled.lng
      options.onMove({ latitude: settled.lat, longitude })
    })
    // A click or tap brings that place under the pin.
    shown.on('click', event => { shown.panTo(event.lngLat, undefined, { originalEvent: event.originalEvent }) })

    await Promise.race([
      new Promise<void>((resolve, reject) => {
        // Until the style has arrived nothing else is requested, so an error is about the style.
        const failed = shown.on('error', () => reject(new Error(UNAVAILABLE)))
        shown.once('style.load', () => { failed.unsubscribe(); resolve() })
      }),
      stopped,
    ])

    return {
      setCenter(center) {
        if (destroyed) return
        reported = false
        shown.jumpTo({ center: [center.longitude, center.latitude], zoom: CHOSEN_AREA_ZOOM })
        settled = shown.getCenter()
      },
      destroy,
    }
  } catch (failure) {
    destroy()
    throw failure
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
