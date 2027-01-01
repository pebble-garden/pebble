export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

export type Toast = { id: number; message: string; tone: 'default' | 'error' }
export const toastEvent = 'pebble:toast'
let nextToast = 1

// Confirms a completed action only. Errors that need a decision stay inline.
export function toast(message: string, tone: Toast['tone'] = 'default') {
  window.dispatchEvent(new CustomEvent<Toast>(toastEvent, { detail: { id: nextToast++, message, tone } }))
}
