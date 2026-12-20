import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { z } from 'zod'
import { apiUrl } from '../platform/native'

// Google sign-in in the Android app. The API runs Google's redirect flow in a Custom Tab and sends
// the browser back to the app's URL scheme with a one-minute, single-use code. The app trades that
// code, with a verifier only it knows, for its bearer token (see auth-client.ts). The scheme is the
// application id, so the production and dev builds each receive only their own sign-ins.

const PENDING_KEY = 'pebble.google.pending'
const Pending = z.object({ verifier: z.string(), returnTo: z.string() })

/** Waits this long after the browser closes for the sign-in to come back before calling it cancelled. */
export const CANCEL_GRACE_MS = 1500

// True from opening the browser until the sign-in comes back or is given up on.
let waiting = false
// Addresses already read. Android reports the address the app was launched with for as long as it runs.
const read = new Set<string>()

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * Opens Google's sign-in in a Custom Tab. The verifier and the page to open afterwards are kept in
 * storage, so a sign-in still finishes if Android stopped the app while the browser was open.
 */
export async function openGoogleSignIn(returnTo: string) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const { id: scheme } = await App.getInfo()
  try { localStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, returnTo })) } catch { /* The return then reads as expired. */ }
  waiting = true
  await Browser.open({ url: apiUrl(`/api/auth/native/google?${new URLSearchParams({ scheme, challenge })}`) })
}

/**
 * What an address the app was opened with says about a Google sign-in, or `null` when it is not
 * one or was already read. The waiting sign-in is used up either way: its verifier is only good
 * for one code.
 */
export async function readGoogleReturn(url: string) {
  const { id: scheme } = await App.getInfo()
  let address: URL
  try { address = new URL(url) } catch { return null }
  if (address.protocol !== `${scheme}:` || address.host !== 'google' || read.has(url)) return null
  read.add(url)

  waiting = false
  void Browser.close().catch(() => undefined)
  let pending: z.infer<typeof Pending> | null = null
  try {
    const stored = Pending.safeParse(JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null'))
    pending = stored.success ? stored.data : null
    localStorage.removeItem(PENDING_KEY)
  } catch { /* Nothing was kept, so the code cannot be traded. */ }
  return {
    code: address.searchParams.get('code'),
    error: address.searchParams.get('error'),
    verifier: pending?.verifier ?? null,
    returnTo: pending?.returnTo ?? '/',
  }
}

/**
 * Calls `cancelled` when the browser is closed while a sign-in waits and no answer follows within
 * the grace period. Returns the function that stops listening.
 */
export function onGoogleSignInCancelled(cancelled: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const listener = Browser.addListener('browserFinished', () => {
    if (!waiting) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!waiting) return
      waiting = false
      cancelled()
    }, CANCEL_GRACE_MS)
  })
  void listener.catch(() => undefined)
  return () => {
    clearTimeout(timer)
    void listener.then(handle => handle.remove()).catch(() => undefined)
  }
}
