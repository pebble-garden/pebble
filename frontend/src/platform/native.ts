import { Capacitor } from '@capacitor/core'

export const isNative = () => Capacitor.isNativePlatform()

// Web build: VITE_API_BASE_URL is unset, so requests stay same-origin (/api/...).
// Android build: set to the hosted site, because the WebView origin is https://localhost.
export function apiUrl(path: string) {
  const base = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''
  return `${base}${path}`
}
