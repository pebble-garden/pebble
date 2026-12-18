import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type PointerEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { photoCaptionLimit, photoLimit, photoUploadBytes, photoUploadTypes, type Gallery, type Photo } from '../../../../shared/photos'
import { contactDetailsHint } from '../../../../shared/profile-prompts'
import { ApiRequestError } from '../../auth/authorizedRequest'
import { galleryKey, photosClient, useGallery, usePhotoUrl } from './photos-client'
import { toast } from '../../ui/feedback'
import { useCurrent } from '../../auth/current'
import { ActionButton, ErrorMessage, Modal, PersonPhoto, ResourceState } from '../../ui/common'
import { MediaImage } from '../../ui/loading/MediaImage'
import { haptic } from '../../ui/feedback'
import './photo-gallery.css'

/**
 * A person's photos on a card, one at a time: tap the sides, swipe or use the arrow keys to move
 * between them. With no photos it shows the person's initial.
 */
export function DiscoverPhotos({ name, photos }: { name: string; photos: readonly Photo[] }) {
  return <DiscoverPhotoViewer key={photos.map(photo => photo.id).join(':')} name={name} photos={photos}/>
}

function DiscoverPhotoViewer({ name, photos }: { name: string; photos: readonly Photo[] }) {
  const [position, setPosition] = useState(1)
  const count = Math.max(1, photos.length)
  const shown = photos[position - 1]
  const caption = shown?.caption ?? null
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null)
  const instructions = useId()
  function step(delta: number) {
    setPosition(before => Math.max(1, Math.min(count, before + delta)))
  }

  return <div className="discovery-photo-viewer" data-swipe={count > 1 || undefined}
    role={count > 1 ? 'group' : undefined} aria-label={count > 1 ? `${name}’s photos` : undefined}
    aria-describedby={count > 1 ? instructions : undefined} tabIndex={count > 1 ? 0 : undefined}
    onDragStart={event => event.preventDefault()}
    onPointerDown={event => {
      if (count < 2 || !event.isPrimary || event.button !== 0) return
      // Progress segments (and any control layered on the photo) handle their own taps.
      if ((event.target as Element).closest('button, a')) return
      swipe.current = { id:event.pointerId, x:event.clientX, y:event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerUp={event => {
      const start = swipe.current
      if (!start || start.id !== event.pointerId) return
      swipe.current = null
      const dx = event.clientX - start.x, dy = event.clientY - start.y
      if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.25) step(dx < 0 ? 1 : -1)
      else if (Math.hypot(dx, dy) < 10) {
        // A tap on the left third goes back; anywhere else goes forward.
        const box = event.currentTarget.getBoundingClientRect()
        step(event.clientX - box.left < box.width * 0.35 ? -1 : 1)
      }
    }}
    onLostPointerCapture={() => { swipe.current = null }}
    onKeyDown={event => {
      if (count < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      event.preventDefault()
      step(event.key === 'ArrowLeft' ? -1 : 1)
    }}>
    {position === 1
      ? <PersonPhoto photoId={shown?.id ?? null} name={name} large/>
      : <CardPhoto photoId={shown!.id} alt={`${name}, photo ${position}`}/>}
    {caption && <p className={`photo-caption ${count > 1 ? 'below-progress' : ''}`} key={`${position}:${caption}`}>{caption}</p>}
    {count > 1 && <>
      <div className="discover-photo-progress" aria-label={`Photo ${position} of ${count}`} aria-live="polite">
        <span className="sr-only">{`Photo ${position} of ${count}`}</span>
        {Array.from({ length: count }, (_, i) => <button type="button" key={i} tabIndex={-1}
          aria-label={`Show photo ${i+1}`} aria-current={i+1 === position || undefined}
          className={i+1 === position ? 'current' : ''} onClick={() => setPosition(i+1)}><span aria-hidden="true"/></button>)}
      </div>
      <span className="sr-only" id={instructions}>Tap the sides of the photo, swipe, or use the left and right arrow keys to change photos.</span>
    </>}
  </div>
}

function CardPhoto({ photoId, alt }: { photoId: string; alt: string }) {
  const photo = usePhotoUrl(photoId)
  return photo.url
    ? <MediaImage src={photo.url} className="portrait large-avatar" alt={alt}/>
    : <div className="discovery-photo-status" role="status">{photo.failed ? 'Photo unavailable' : 'Loading photo…'}</div>
}

type PhotoDrag = {
  id: number; position: number; revision: number; x: number; y: number; image?: string;
  active: boolean; target: number | null;
}

function GalleryPhoto({ photoId, position, thumbnail }: {
  photoId: string; position: number; thumbnail?: ButtonHTMLAttributes<HTMLButtonElement>
}) {
  const photo = usePhotoUrl(photoId)
  if (!photo.url) return <div className={thumbnail ? 'gallery-thumbnail' : 'gallery-full-photo'}>
    <span role="status">{photo.failed ? 'Photo unavailable' : 'Loading…'}</span>
  </div>
  const image = <MediaImage src={photo.url} alt={`Photo ${position}`} draggable={false}/>
  return thumbnail
    ? <button type="button" className="gallery-thumbnail" aria-label={`Preview photo ${position}`}
        aria-haspopup="dialog" {...thumbnail}>{image}{position === 1 && <span className="gallery-main-badge" aria-hidden="true">Main</span>}</button>
    : <div className="gallery-full-photo">{image}</div>
}

export function PhotoGalleryEditor({ close }: { close: () => void }) {
  const busy = useRef(false)
  return <Modal title="Profile photos" className="photo-gallery-modal" close={() => { if (!busy.current) close() }}>
    <PhotoGalleryPanel busyRef={busy}/>
  </Modal>
}

// The same photo manager, used in the dialog and directly on the Profile page.
export function PhotoGalleryPanel({ inline = false, busyRef }: { inline?: boolean; busyRef?: { current: boolean } }) {
  const owner = useCurrent().session.user.id
  const query = useGallery()
  const cache = useQueryClient()
  const [selection, setSelection] = useState<{ file: File; url: string } | null>(null)
  const [preview, setPreview] = useState<{ photoId: string } | null>(null)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reconcile, setReconcile] = useState(false)
  const [error, setError] = useState('')
  const [dragPreview, setDragPreview] = useState<PhotoDrag | null>(null)
  const drag = useRef<PhotoDrag | null>(null)
  const grid = useRef<HTMLOListElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const suppressTap = useRef(false)
  const [announcement, setAnnouncement] = useState('')
  const dragInstructions = useId()
  const input = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const flushCaption = useRef<(() => Promise<boolean>) | null>(null)
  const url = selection?.url
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])

  const state = query.data
  const count = state?.photos.length ?? 0
  const disabled = busy || reconcile || !state || query.isError || query.isFetching
  const previewIndex = preview && state ? state.photos.findIndex(photo => photo.id === preview.photoId) : -1
  const previewPosition = previewIndex + 1

  function select(file: File) {
    if (disabled || lock.current || !state || count >= photoLimit) return
    if (!(photoUploadTypes as readonly string[]).includes(file.type) || file.size > photoUploadBytes) {
      setError('Choose a JPEG, PNG or WebP photo up to 5 MB.')
      return
    }
    setError('')
    setSelection({ file, url: URL.createObjectURL(file) })
    void edit({ action:'add', file })
  }

  async function edit(change: { action: 'add'; file: File } | { action: 'move'; position: number; toPosition: number } | { action: 'remove'; position: number }) {
    if (!state || disabled || lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    const expectedRevision = state.revision, requestId = crypto.randomUUID()
    try {
      const next = change.action === 'add'
        ? await photosClient.add(change.file, expectedRevision, requestId)
        : await photosClient.change(change.action === 'move'
          ? { action: 'move', expectedRevision, requestId, photoId: state.photos[change.position - 1]!.id, toPosition: change.toPosition }
          : { action: 'remove', expectedRevision, requestId, photoId: state.photos[change.position - 1]!.id })
      cache.setQueryData<Gallery>(galleryKey(owner), next)
      if (change.action === 'add') setSelection(null)
      if (change.action === 'add') toast('Photo added')
      if (change.action === 'move') {
        setAnnouncement(`Photo moved to position ${change.toPosition}.`)
        setPreview(null)
      }
      if (change.action === 'remove') setPreview(null)
      setRemoving(false)
    } catch (failure) {
      // An answer that refuses the change means nothing changed: say so and keep editing.
      const refused = failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && failure.code !== 'revision_conflict'
      if (refused) {
        setError(failure.code === 'rate_limited' ? 'Photo limit reached. Try again later.'
          : failure.code === 'unsupported_photo' || failure.code === 'photo_unreadable' ? 'That file isn’t a photo we can use.'
          : failure.message)
        setSelection(null)
      } else {
        setError(failure instanceof ApiRequestError && failure.code === 'revision_conflict'
          ? 'Your photos changed on another device. Reload them before changing them again.'
          : 'Photo change could not be confirmed. Reload your photos to see whether it was saved.')
        setReconcile(true)
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function dropTarget(x: number, y: number) {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-gallery-position]')
    return tile && grid.current?.contains(tile) ? Number(tile.dataset.galleryPosition) : null
  }

  function startHold(event: PointerEvent<HTMLButtonElement>, position: number) {
    if (!event.isPrimary || event.button !== 0) return
    suppressTap.current = false
    if (disabled || !state || count < 2) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      id:event.pointerId, position, revision:state.revision, x:event.clientX, y:event.clientY,
      image:event.currentTarget.querySelector('img')?.src, active:false, target:position,
    }
    holdTimer.current = setTimeout(() => {
      const pressed = drag.current
      if (!pressed) return
      suppressTap.current = true
      const active = { ...pressed, active:true }
      drag.current = active
      setDragPreview(active)
      haptic('light')
    }, 600)
  }

  function cancelDrag() {
    clearTimeout(holdTimer.current)
    drag.current = null
    setDragPreview(null)
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const pressed = drag.current
    if (!pressed || pressed.id !== event.pointerId) return
    if (!pressed.active) {
      if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 8) {
        suppressTap.current = true
        cancelDrag()
      }
      return
    }
    const current = { ...pressed, x:event.clientX, y:event.clientY, target: dropTarget(event.clientX,event.clientY) }
    drag.current = current
    setDragPreview(current)
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const pressed = drag.current
    if (!pressed || pressed.id !== event.pointerId) return
    const toPosition = dropTarget(event.clientX,event.clientY)
    cancelDrag()
    if (pressed.active && pressed.revision === state?.revision && toPosition && toPosition !== pressed.position)
      void edit({ action:'move', position:pressed.position, toPosition })
  }

  // Let a normal touch scroll. Only a held tile takes over the gesture.
  useEffect(() => {
    const element = panel.current
    function keepDragOnPhoto(event: TouchEvent) {
      if (drag.current?.active && event.cancelable) event.preventDefault()
    }
    element?.addEventListener('touchmove', keepDragOnPhoto, { passive:false })
    return () => {
      element?.removeEventListener('touchmove', keepDragOnPhoto)
      clearTimeout(holdTimer.current)
    }
  }, [])

  // Scroll at the edges so the offscreen row is reachable while holding a photo.
  const isDragging = dragPreview !== null
  useEffect(() => {
    if (!isDragging) return
    let frame: number
    const sheet = grid.current?.closest('dialog')
    const scroller = sheet ?? document.scrollingElement
    function scroll() {
      const pointer = drag.current
      if (!pointer || !scroller) return
      const { top, bottom } = sheet?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight - 76 }
      const y = pointer.y
      const direction = y >= top && y < top + 56 ? -1 : y <= bottom && y > bottom - 56 ? 1 : 0
      if (direction) {
        const before = scroller.scrollTop
        scroller.scrollBy({top: direction * 8, behavior: 'instant'})
        if (before !== scroller.scrollTop) setDragPreview({ ...pointer, target: dropTarget(pointer.x, pointer.y) })
      }
      frame = requestAnimationFrame(scroll)
    }
    frame = requestAnimationFrame(scroll)
    return () => cancelAnimationFrame(frame)
  }, [isDragging])

  async function reload() {
    const result = await query.refetch()
    if (result.isSuccess) {
      setReconcile(false)
      setError('')
      setPreview(null)
      setRemoving(false)
      setSelection(null)
    }
  }

  // Make the phone Back gesture close the preview sheet instead of leaving the page.
  const previewOpen = preview !== null
  useEffect(() => {
    if (!previewOpen) return
    let pushed = false, popped = false
    const timer = setTimeout(() => {
      window.history.pushState({ ...window.history.state, photoPreview: true }, '')
      pushed = true
    }, 0)
    async function onPop() {
      if (!pushed) return
      const flush = flushCaption.current
      if (flush) {
        // Keep the sheet in history until the draft has actually been saved.
        window.history.pushState({ ...window.history.state, photoPreview: true }, '')
        if (!await flush()) return
      } else {
        popped = true
      }
      setPreview(null)
      setRemoving(false)
    }
    window.addEventListener('popstate', onPop)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('popstate', onPop)
      if (pushed && !popped && window.history.state?.photoPreview) window.history.back()
    }
  }, [previewOpen])

  // A typed caption is saved before the sheet closes or the photo moves.
  async function closePreview() {
    if (lock.current) return
    if (await flushCaption.current?.() === false) return
    setPreview(null)
    setRemoving(false)
  }
  async function makeMain(position: number) {
    if (await flushCaption.current?.() === false) return
    void edit({ action:'move', position, toPosition:1 })
  }

  useEffect(() => { if (busyRef) busyRef.current = busy })
  const addPhoto = !selection && !removing && state && count < photoLimit
    ? <ActionButton secondary={inline} disabled={disabled} onClick={() => input.current?.click()}>Add photo</ActionButton>
    : null
  return <div ref={panel} className={`photo-gallery-panel ${inline ? 'photo-gallery-inline' : ''}`}>
    {!inline && <p className="photo-gallery-note">Add up to four photos. The first is your profile photo and appears first in Friends and Dating.</p>}
    <span className="sr-only" role="status">{announcement}</span>
    <ResourceState loading={query.isPending} error={query.isError ? 'Your photos couldn’t be loaded.' : ''} reload={() => void reload()}/>
    {state && <>
      <div className="photo-gallery-toolbar">
        <div className="photo-gallery-count" role="status">{count} of {photoLimit} photos</div>
        {inline && addPhoto}
      </div>
      {count > 0 && <p className="photo-gallery-reorder-note">
        Tap a photo to preview.{count > 1 && ' Hold and drag to reorder.'}
        {count > 1 && <span id={dragInstructions} className="sr-only"> Use the arrow keys on a photo to move it.</span>}
      </p>}
      {count > 0 && <ol ref={grid} className="photo-gallery-grid">
        {state.photos.map((photo, index) => {
          const position = index+1
          return <li key={photo.id} data-gallery-position={position}
            className={dragPreview?.position === position ? 'drag-source' : dragPreview?.target === position ? 'drop-target' : undefined}>
            <GalleryPhoto photoId={photo.id} position={position} thumbnail={{
              'aria-describedby':count > 1 ? dragInstructions : undefined,
              onClick: event => {
                if (event.detail !== 0 && suppressTap.current) return
                setRemoving(false)
                setPreview({ photoId: photo.id })
              },
              onPointerDown: event => startHold(event,position),
              onPointerMove: moveDrag,
              onPointerUp: finishDrag,
              onPointerCancel: cancelDrag,
              onLostPointerCapture: cancelDrag,
              onContextMenu: event => event.preventDefault(),
              onKeyDown: event => {
                if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return
                event.preventDefault()
                const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
                const toPosition = position + delta
                if (toPosition >= 1 && toPosition <= count) void edit({ action:'move', position, toPosition })
              },
            }}/>
          </li>
        })}
      </ol>}
      {dragPreview?.image && <img src={dragPreview.image} alt="" className="photo-gallery-drag-preview"
        style={{ left:dragPreview.x, top:dragPreview.y }} draggable={false}/>}
      {selection && <div className="photo-gallery-selection">
        <img src={selection.url} alt="New photo preview"/>
        <div>
          <p role="status">{busy ? 'Adding photo…' : 'Reload photos to check whether your photo was added.'}</p>
        </div>
      </div>}
      {!inline && addPhoto}
      <input hidden aria-label="Choose a gallery photo" ref={input} type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) select(file)
      }}/>
    </>}
    {!preview && <ErrorMessage>{error}</ErrorMessage>}
    {reconcile && !preview && <ActionButton secondary disabled={query.isFetching} onClick={() => void reload()}>Reload photos</ActionButton>}
    {preview && <Modal variant="sheet" className="photo-preview-modal"
      title={previewPosition === 1 ? 'Profile photo' : previewPosition > 0 ? `Photo ${previewPosition}` : 'Photo'}
      close={() => void closePreview()}>
      {previewPosition > 0
        ? <GalleryPhoto photoId={preview.photoId} position={previewPosition}/>
        : <p role="status">Your photos changed. Reload to see the current order.</p>}
      {state && previewPosition > 0 && !removing &&
        <PhotoCaptionEditor key={preview.photoId} gallery={state} photo={state.photos[previewIndex]!} disabled={disabled} flushRef={flushCaption}/>}
      {previewPosition > 0 && <div className="photo-preview-actions">
        {removing ? <>
          <p role="status">{previewPosition === 1 ? 'Remove your current profile photo?' : `Remove photo ${previewPosition}?`}</p>
          <ActionButton disabled={disabled} onClick={() => void edit({ action:'remove', position:previewPosition })}>
            {busy ? 'Removing…' : 'Confirm removal'}
          </ActionButton>
          <ActionButton secondary disabled={busy} onClick={() => setRemoving(false)}>Cancel</ActionButton>
        </> : <>
          {previewPosition !== 1 &&
            <ActionButton disabled={disabled} onClick={() => void makeMain(previewPosition)}>
              {busy ? 'Saving…' : 'Make profile photo'}
            </ActionButton>}
          <ActionButton secondary disabled={disabled} onClick={() => setRemoving(true)}>Remove photo</ActionButton>
        </>}
      </div>}
      <ErrorMessage>{error}</ErrorMessage>
      {(reconcile || query.isError || previewPosition === 0) &&
        <ActionButton secondary disabled={query.isFetching || busy} onClick={() => void reload()}>Reload photos</ActionButton>}
    </Modal>}
  </div>
}

// Optional caption for one photo. It stays with the photo when photos move.
function PhotoCaptionEditor({ gallery, photo, disabled, flushRef }: {
  gallery: Gallery; photo: Photo; disabled: boolean; flushRef: { current: (() => Promise<boolean>) | null }
}) {
  const owner = useCurrent().session.user.id
  const cache = useQueryClient()
  const saved = photo.caption ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const value = draft ?? saved
  const hint = contactDetailsHint(value)
  const changed = draft !== null && draft.trim() !== saved
  const canSave = !disabled && !saving && changed
  async function save(): Promise<boolean> {
    if (!canSave) return false
    setSaving(true)
    setError('')
    try {
      cache.setQueryData<Gallery>(galleryKey(owner), await photosClient.caption(photo.id, gallery.revision, value))
      setDraft(null)
      haptic('success')
      toast(value.trim() ? 'Caption saved' : 'Caption removed')
      return true
    } catch (failure) {
      setError(failure instanceof ApiRequestError && failure.code === 'revision_conflict'
        ? 'Your photos changed on another device. Reload them before editing the caption.'
        : failure instanceof Error ? failure.message : 'Caption could not be saved.')
      return false
    } finally { setSaving(false) }
  }
  useEffect(() => {
    flushRef.current = changed ? save : null
    return () => { flushRef.current = null }
  })
  return <div className="photo-caption-editor">
    <label htmlFor={`photo-caption-${photo.id}`}>Caption <span>(optional)</span></label>
    <div className="photo-caption-row">
      <input id={`photo-caption-${photo.id}`} maxLength={photoCaptionLimit} placeholder="Add a short caption" value={value}
        disabled={disabled || saving} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void save() } }}/>
      <ActionButton disabled={!canSave} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</ActionButton>
    </div>
    <div className="photo-caption-meta"><span>{hint}</span><span>{value.length}/{photoCaptionLimit}</span></div>
    <ErrorMessage>{error}</ErrorMessage>
  </div>
}
