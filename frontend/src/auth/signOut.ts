import { unregisterPushToken } from '../platform/push'
import { signOut } from './auth-client'

/**
 * Sign-out for the signed-in app. This device's notifications are stopped first, while the
 * session can still authorize it; that gets three seconds and never prevents the sign-out.
 */
export async function signOutOfApp() {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      unregisterPushToken(controller.signal).catch(() => undefined),
      new Promise<void>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve() }, 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  await signOut()
}
