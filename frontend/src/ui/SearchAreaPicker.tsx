import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GeocodedPlace, LocationOrigin, Point, SearchLocation, SearchMode } from '../../../shared/search-locations'
import { ApiRequestError } from '../auth/authorizedRequest'
import { mountSearchMap, type SearchMap } from '../features/matchmaking/location-map'
import { searchLocationClient } from '../features/matchmaking/search-location-client'
import { useSettings } from '../features/account/useSettings'
import { deviceLocationAvailable, requestDeviceLocation } from '../platform/location'
import { ErrorMessage, Icon } from './common'
import { useCurrent } from './current'
import { useModalLayer } from './modal-layer'

type Props = {
  mode: SearchMode
  /** The area the mode's preferences point at, if any. */
  value: Pick<SearchLocation, 'id' | 'areaLabel'> | null
  radiusMiles: number
  disabled?: boolean
  openInitially?: boolean
  onClose?: () => void
  /** Points the mode's preferences at the area the user chose. Resolves to whether that was saved. */
  save: (location: SearchLocation) => Promise<boolean>
}

/**
 * What the user has picked and not yet confirmed. The `requestId` belongs to the pick, so that
 * confirming it a second time, after a save that failed, returns the area made the first time.
 */
type Choice = { requestId: string; origin: LocationOrigin; center: Point; areaLabel: string }

// The map's zoom levels are MapLibre's: one lower than those of maps with 256-pixel tiles.
const UNITED_STATES = { center: { latitude: 39.5, longitude: -98.35 }, zoom: 3 }
const SAVED_AREA_ZOOM = 10

const REQUEST_TIMEOUT_MS = 15_000

/** A signal for one request, which is given up when it takes too long. `release` ends it in any state. */
function requestSignal() {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  return { signal: controller.signal, release: () => { clearTimeout(timer); controller.abort() } }
}

/** A failed request's own words, which are written to be shown. One given up after its time has none and gets `fallback`. */
const told = (failure: unknown, fallback: string) => (failure instanceof ApiRequestError ? failure.message : fallback)

export function LocationPicker(props: Props) {
  const current = useCurrent(), layer = useModalLayer()
  const [open, setOpen] = useState(props.openInitially ?? false)
  return <div className="search-area">
    <button type="button" className="account-area search-area-button" disabled={props.disabled || !layer} onClick={() => setOpen(true)}>
      <span><span className="search-area-label">Search area</span><span>{props.value?.areaLabel || 'Choose an area'}</span></span><Icon name="ChevronRight"/>
    </button>
    {open && layer?.host && createPortal(<SearchAreaSheet key={`${props.mode}:${current.session.user.id}`} {...props} close={() => { setOpen(false); props.onClose?.() }}/>, layer.host)}
  </div>
}

function SearchAreaSheet({ mode, value, radiusMiles, disabled, save, close }: Props & { close: () => void }) {
  const current = useCurrent(), { activate } = useModalLayer()!
  // Allowing the device location is recorded in the settings, where it can be switched off again.
  const settings = useSettings(current.session.user.id)
  const savedId = value?.id
  // Where the map opens: at the saved area once it has been read, over the whole country without one.
  const [start, setStart] = useState(savedId ? null : UNITED_STATES)
  const [ready, setReady] = useState(false), [mapFailed, setMapFailed] = useState(false), [attempt, setAttempt] = useState(0)
  const [error, setError] = useState(''), [query, setQuery] = useState('')
  const [suggestions, setSuggestions] = useState<GeocodedPlace[]>([]), [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [searching, setSearching] = useState(false), [locating, setLocating] = useState(false), [saving, setSaving] = useState(false)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [label, setLabel] = useState(value?.areaLabel ?? '')
  // Searching by name and the device's position need no map: both stay in use when it cannot be shown.
  const usable = ready || mapFailed
  const mapElement = useRef<HTMLDivElement>(null), map = useRef<SearchMap | null>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const alive = useRef(true), savingRef = useRef(false)
  // `version` counts what the user has done to pick an area. An answer that arrives under an
  // older count is about a pick the user has moved on from, and is dropped.
  const version = useRef(0), release = useRef<(() => void) | null>(null), moveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const back = useRef(close), picked = useRef<Point | null>(null)
  useLayoutEffect(() => { back.current = close }, [close])
  useLayoutEffect(() => { picked.current = choice?.center ?? null }, [choice])
  useEffect(() => activate(() => { if (!savingRef.current) back.current() }), [activate])
  useEffect(() => { const frame = requestAnimationFrame(() => backButton.current?.focus()); return () => cancelAnimationFrame(frame) }, [])

  const moveOn = useCallback(() => {
    version.current++
    release.current?.()
    release.current = null
    if (moveTimer.current) clearTimeout(moveTimer.current)
  }, [])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; moveOn() }
  }, [moveOn])

  useEffect(() => {
    if (!savedId) return
    let live = true
    const request = requestSignal()
    void searchLocationClient.get(savedId, request.signal).then(saved => {
      if (!live) return
      setLabel(saved.areaLabel)
      setStart({ center: saved.center, zoom: SAVED_AREA_ZOOM })
    }, () => {
      if (!live) return
      setLabel('')
      setError('Your previous area could not be loaded. Search for an area to confirm it again.')
      setStart(UNITED_STATES)
    }).finally(request.release)
    return () => { live = false; request.release() }
  }, [savedId])

  const nameArea = useCallback(async (center: Point, origin: 'map-pin' | 'device-assisted') => {
    moveOn()
    const mine = version.current, request = requestSignal()
    release.current = request.release
    setChoice(null); setLocating(true); setError('')
    try {
      const { areaLabel } = await searchLocationClient.reverseGeocode(center, request.signal)
      if (mine !== version.current) return
      setChoice({ requestId: crypto.randomUUID(), origin, center, areaLabel }); setLabel(areaLabel); setLocating(false)
      if (origin === 'device-assisted') map.current?.setCenter(center)
    } catch (failure) {
      if (mine !== version.current) return
      setLabel(''); setLocating(false); setError(told(failure, 'Choose an area again.'))
    } finally {
      request.release()
    }
  }, [moveOn])

  // The map reports that the user has started to move it, and then where it came to rest.
  const move = useCallback((center?: Point) => {
    if (savingRef.current) return
    moveOn()
    setChoice(null); setLabel(''); setLocating(true); setSuggestions([])
    if (center) moveTimer.current = setTimeout(() => void nameArea(center, 'map-pin'), 450)
  }, [moveOn, nameArea])

  useEffect(() => {
    if (!start || !mapElement.current) return
    let live = true, mounted: SearchMap | null = null
    const controller = new AbortController()
    void mountSearchMap(mapElement.current, {
      center: start.center, zoom: start.zoom, radiusMiles, signal: controller.signal,
      onMoving: () => { if (live) move() },
      onMove: center => { if (live) move(center) },
    }).then(result => {
      if (!live) { result.destroy(); return }
      mounted = result; map.current = result; setReady(true)
      // An area picked while the map could not be shown is where a map that loads on Retry opens.
      if (picked.current) result.setCenter(picked.current)
    }, failure => {
      if (!live) return
      setMapFailed(true); setError(failure instanceof Error ? failure.message : 'The map could not load.')
    })
    return () => { live = false; controller.abort(); mounted?.destroy(); map.current = null }
  }, [start, attempt, radiusMiles, move])

  useEffect(() => {
    const text = query.trim()
    if (text.length < 2 || !usable || saving) return
    let live = true, request: ReturnType<typeof requestSignal> | null = null
    const timer = setTimeout(() => {
      request = requestSignal()
      void searchLocationClient.geocode(text, request.signal).then(
        result => { if (live) setSuggestions(result.places) },
        failure => { if (live) setError(told(failure, 'Search is unavailable.')) },
      ).finally(() => { request?.release(); if (live) setSearching(false) })
    }, 300)
    return () => { live = false; clearTimeout(timer); request?.release() }
  }, [query, usable, saving])

  function select(place: GeocodedPlace) {
    moveOn()
    setSuggestions([]); setQuery(''); setSearching(false); setActiveSuggestion(-1); setLocating(false); setError('')
    setChoice({ requestId: crypto.randomUUID(), origin: 'place-search', center: place.center, areaLabel: place.areaLabel })
    setLabel(place.areaLabel)
    map.current?.setCenter(place.center)
  }

  async function currentLocation() {
    if (locating || savingRef.current || current.busy || !current.available) return
    moveOn()
    const mine = version.current
    setChoice(null); setLocating(true); setError(''); setQuery(''); setSuggestions([]); setSearching(false)
    try {
      const position = await requestDeviceLocation(async () => {
        if (mine !== version.current) throw new Error('Location request cancelled.')
        if (settings.settings && !settings.settings.location && !await settings.save({ location: true })) {
          throw new Error('Location permission was granted, but your search setting could not be saved. Try again.')
        }
      })
      if (mine !== version.current) return
      if (position.coords.accuracy > 1000 || Date.now() - position.timestamp > 5 * 60_000 || position.timestamp > Date.now() + 15000) throw new Error('Your location is too imprecise. Search for an area or move the map instead.')
      await nameArea({ latitude: position.coords.latitude, longitude: position.coords.longitude }, 'device-assisted')
    } catch (failure) {
      if (mine !== version.current) return
      setLocating(false)
      setError(failure instanceof Error && !('code' in failure) ? failure.message : 'Your device location is unavailable. Search for an area or move the map instead.')
    }
  }

  async function confirm() {
    if (!choice || disabled || savingRef.current) return
    savingRef.current = true; setSaving(true); setError('')
    const request = requestSignal()
    release.current = request.release
    try {
      const location = await searchLocationClient.create({ ...choice, mode }, request.signal)
      if (!alive.current) return
      if (await save(location)) back.current()
      else setError('The save could not be confirmed. Go back and reload saved preferences before trying again.')
    } catch (failure) {
      if (alive.current) setError(told(failure, 'The search area could not be saved.'))
    } finally {
      request.release()
      if (alive.current) { savingRef.current = false; setSaving(false) }
    }
  }

  return <section className="search-location-sheet" aria-label="Choose search area" aria-busy={saving}>
    <header className="row"><button ref={backButton} type="button" className="round" aria-label="Back to preferences" disabled={saving} onClick={close}><Icon name="Back"/></button><h2>Search area</h2></header>
    <div className="location-search-controls">
      <input type="search" role="combobox" aria-label="Search city or neighborhood" aria-expanded={suggestions.length > 0} aria-controls="location-suggestions" aria-autocomplete="list" aria-activedescendant={activeSuggestion >= 0 ? `location-suggestion-${activeSuggestion}` : undefined}
        placeholder="Search city or neighborhood" maxLength={120} value={query} disabled={!usable || saving} onChange={event => {
          moveOn()
          setQuery(event.target.value); setSuggestions([]); setActiveSuggestion(-1); setSearching(event.target.value.trim().length >= 2); setChoice(null); setLocating(false); setError('')
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActiveSuggestion(index => Math.max(0, Math.min(suggestions.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))) }
          if (event.key === 'Enter') { event.preventDefault(); if (suggestions[activeSuggestion]) select(suggestions[activeSuggestion]) }
          if (event.key === 'Escape' && suggestions.length) { event.preventDefault(); event.stopPropagation(); setSuggestions([]) }
        }}/>
      <button type="button" className="location-current" disabled={!usable || saving || locating || current.busy || !current.available || !deviceLocationAvailable()} onClick={() => void currentLocation()}><Icon name="Location"/>Use my current location</button>
      {searching && <span role="status">Searching…</span>}
      {!searching && query.trim().length >= 2 && !suggestions.length && !error && <span role="status">No areas found.</span>}
      {!!suggestions.length && <ul id="location-suggestions" className="location-suggestions" role="listbox" aria-label="Areas">{suggestions.map((place, index) => <li key={place.description} id={`location-suggestion-${index}`} role="option" aria-selected={activeSuggestion === index}><button type="button" onClick={() => select(place)}>{place.description}</button></li>)}</ul>}
    </div>
    <div className="location-map-frame" inert={saving}>
      <div ref={mapElement} className="location-map"/>
      {ready && <div className={`location-center-pin ${locating ? 'moving' : ''}`} aria-hidden="true"><Icon name="Location"/></div>}
      {!ready && !mapFailed && <p className="location-map-loading" role="status">Loading map…</p>}
    </div>
    <footer className="location-picker-footer">
      <p className="location-chosen" role="status">{locating ? 'Finding area…' : label || 'Choose an area'}</p>
      <ErrorMessage>{error}</ErrorMessage>
      {mapFailed && <button type="button" className="btn light" onClick={() => { setMapFailed(false); setError(''); setAttempt(count => count + 1) }}>Retry map</button>}
      <button type="button" className="btn" disabled={!choice || !usable || locating || saving || disabled} onClick={() => void confirm()}>{saving ? 'Saving…' : 'Set search area'}</button>
    </footer>
  </section>
}
