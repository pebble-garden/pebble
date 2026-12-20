import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { authErrorCode, finishGoogleSignIn } from '../auth/auth-client'
import { onGoogleSignInCancelled } from '../auth/native-google'
import { isNative } from './native'

// Screens that are open to a signed-out person. Back from them falls back to sign-in.
const authPaths = new Set(['/login', '/register', '/forgot-password', '/auth/forgot-password', '/auth/confirm', '/auth/reset', '/auth/email-change'])
const roots = new Set(['/', '/home', '/community', '/login'])

function cancelDialog() {
  const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
  // Focus belongs to the top modal even when it was opened out of DOM order.
  const focused = document.activeElement?.closest('dialog')
  const dialog = dialogs.find(element => element === focused) ?? dialogs.at(-1)
  if (!dialog) return false
  // React owns nested-layer Back and busy guards. Synthetic cancel has no default
  // action, so only perform the browser's close action if nobody prevented it.
  if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
  return true
}

function fallback(pathname: string, search: string) {
  if (pathname.startsWith('/matchmaking/')) return '/matchmaking'
  if (pathname.startsWith('/messages/')) return '/messages'
  if (pathname.startsWith('/events/')) return `/events${search}`
  if (pathname === '/profile' && new URLSearchParams(search).has('section')) return '/profile'
  if (authPaths.has(pathname)) return '/login'
  return '/'
}

// Renders nothing. Mount once inside the router, outside AccountBoundary.
export default function NativeBridge() {
  const navigate = useNavigate()
  const location = useLocation()
  const router = useRef({ navigate, location })
  useLayoutEffect(() => { router.current = { navigate, location } }, [navigate, location])

  useEffect(() => {
    if (!isNative()) return
    let live = true

    // Android's IME consumes Back before this callback. Do not synthesize Escape
    // or blur inputs here: that would bypass modal cancellation and keyboard order.
    const backListener = App.addListener('backButton', () => {
      if (!live || cancelDialog()) return
      // This disclosure is a transient menu, unlike persistent details/accordions.
      const options = document.querySelector<HTMLDetailsElement>('details.chat-options[open]')
      if (options) {
        options.open = false
        options.querySelector('summary')?.focus()
        return
      }
      const { navigate, location: { pathname, search } } = router.current
      if (roots.has(pathname) || (pathname === '/matchmaking' && !search)) {
        void App.minimizeApp().catch(() => {})
        return
      }
      // Router idx excludes the WebView's pre-app/auth bootstrap history.
      const idx: unknown = window.history.state?.idx
      void Promise.resolve(typeof idx === 'number' && idx > 0
        ? navigate(-1)
        : navigate(fallback(pathname, search), { replace: true })).catch(() => {})
    })
    // Catch a registration failure immediately, including before async cleanup.
    void backListener.catch(() => {})

    // target="_blank" links (e.g. "View original listing") go to the system browser.
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null
      if (!anchor || !/^https?:\/\//i.test(anchor.href)) return
      event.preventDefault()
      void Browser.open({ url: anchor.href }).catch(() => {})
    }
    document.addEventListener('click', onClick)

    return () => {
      live = false
      document.removeEventListener('click', onClick)
      void backListener.then(handle => handle.remove()).catch(() => {})
    }
  }, [])

  // A Google sign-in comes back as an address the app is opened with, also when Android had
  // stopped the app meanwhile. It ends on the page it started for, or on sign-in with the reason.
  useEffect(() => {
    if (!isNative()) return
    let live = true
    const failed = (code: string) => {
      if (live) void Promise.resolve(router.current.navigate(`/login?${new URLSearchParams({ error: code })}`, { replace: true })).catch(() => {})
    }
    const opened = (url: string) => {
      void finishGoogleSignIn(url).then(
        returnTo => { if (live && returnTo !== null) void Promise.resolve(router.current.navigate(returnTo, { replace: true })).catch(() => {}) },
        failure => failed(authErrorCode(failure) || 'unknown'),
      )
    }
    const urlListener = App.addListener('appUrlOpen', ({ url }) => opened(url))
    void urlListener.catch(() => {})
    void App.getLaunchUrl().then(launch => { if (launch?.url) opened(launch.url) }).catch(() => {})
    const stopCancel = onGoogleSignInCancelled(() => failed('google_cancelled'))

    return () => {
      live = false
      stopCancel()
      void urlListener.then(handle => handle.remove()).catch(() => {})
    }
  }, [])

  return null
}
