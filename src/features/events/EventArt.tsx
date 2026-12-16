import type { ReactNode } from 'react'
import { MediaImage } from '../../ui/loading/MediaImage'
import { eventType, posterUrl, type EventType } from './directory'

const glyphs: Record<EventType | 'search' | 'calendar' | 'pin' | 'link' | 'close' | 'back' | 'expand' | 'people', ReactNode> = {
  social: <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.6L3.5 20.5l1.4-4.8A8.5 8.5 0 1 1 21 11.5ZM8.5 11.5h.01M12.5 11.5h.01M16.5 11.5h.01" />,
  sports: <><circle cx="12" cy="12" r="9" /><path d="M3.6 9.2c4.2.8 7.4 4 8.4 11.6M20.4 14.8c-4.2-.8-7.4-4-8.4-11.6" /></>,
  arts: <><path d="M9 18V5.5l11-2.2v12.4" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="15.7" r="3" /></>,
  learn: <><path d="M3 7.5 12 3l9 4.5-9 4.5-9-4.5Z" /><path d="M7 9.5v5c0 1.7 2.2 3 5 3s5-1.3 5-3v-5M21 7.5v6" /></>,
  wellness: <path d="M12 20.5s-8-4.6-8-10.6A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8 2.9c0 6-8 10.6-8 10.6Z" />,
  clubs: <path d="M5 21V3.5M5 4h12.5l-2.5 4.5 2.5 4.5H5" />,
  other: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M16 3v4M8 3v4M3.5 10.5h17" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M16 3v4M8 3v4M3.5 10.5h17" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>,
  pin: <><path d="M19.5 10c0 5.8-7.5 11-7.5 11S4.5 15.8 4.5 10a7.5 7.5 0 0 1 15 0Z" /><circle cx="12" cy="10" r="2.6" /></>,
  link: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  back: <path d="m14.5 18-6-6 6-6" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  people: <><circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M15.5 5.2a3.5 3.5 0 0 1 0 6.6M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></>,
}

export function Glyph({ name, className }: { name: keyof typeof glyphs; className?: string }) {
  return <svg className={`ev-glyph${className ? ` ${className}` : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{glyphs[name]}</svg>
}

/** A poster when the source has one; otherwise art in the event type's colours. */
export function EventThumb({ event, className = '', eager = false }: { event: { image_url: string | null; category: string | null }; className?: string; eager?: boolean }) {
  const type = eventType(event.category)
  const src = posterUrl(event.image_url)
  return <span className={`ev-art ev-type-${type} ${className}`} aria-hidden="true">
    <Glyph name={type} />
    {/* A poster that fails to load is hidden so the art underneath shows instead. */}
    {src && <MediaImage className="ev-thumb-image" src={src} alt="" loading={eager ? 'eager' : 'lazy'} referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true }} />}
  </span>
}
