import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountSummary, Onboarding } from '../../../shared/account'
import type { SaveProfile } from '../../../shared/profile'
import { onboard as sendOnboarding, readAccount, saveProfile as sendProfile } from '../features/account/account-client'
import { ApiRequestError } from './authorizedRequest'

type State = {
  account: AccountSummary | null
  loading: boolean
  busy: boolean
  // False while what is shown may differ from what is stored: before the first read, and after a
  // save whose outcome is unknown. Saving waits for a reload then.
  available: boolean
  error: string
}

const UNREAD = 'Your saved account could not be read. Retry before continuing.'
const UNCONFIRMED = 'Your change could not be confirmed. Your draft is kept. Reload your saved profile before saving again.'

/**
 * The signed-in user's account summary, with the two writes that change it: onboarding and the
 * profile save. One write runs at a time. A write the API refused (a 4xx answer) changed nothing
 * and leaves the account usable; one whose answer never arrived may have been stored, so the
 * account must be read again before the next write.
 */
export function useAccountSummary(userId: string) {
  const [state, setState] = useState<State>({ account: null, loading: true, busy: false, available: false, error: '' })
  const [attempt, setAttempt] = useState(0)
  const writing = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    readAccount(userId, controller.signal).then(
      account => setState({ account, loading: false, busy: false, available: true, error: '' }),
      () => { if (!controller.signal.aborted) setState(before => ({ ...before, loading: false, available: false, error: UNREAD })) },
    )
    return () => controller.abort()
  }, [userId, attempt])

  const reload = useCallback(() => {
    if (writing.current) return
    setState(before => ({ ...before, loading: true, error: '' }))
    setAttempt(value => value + 1)
  }, [])

  async function write(run: () => Promise<AccountSummary>) {
    if (writing.current || !state.available) return false
    writing.current = true
    setState(before => ({ ...before, busy: true, error: '' }))
    try {
      const account = await run()
      setState({ account, loading: false, busy: false, available: true, error: '' })
      return true
    } catch (failure) {
      const refused = failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500
      setState(before => ({ ...before, busy: false, available: refused, error: refused ? failure.message : UNCONFIRMED }))
      return false
    } finally {
      writing.current = false
    }
  }

  return {
    ...state,
    reload,
    onboard: (input: Onboarding) => write(() => sendOnboarding(userId, input)),
    saveProfile: (input: SaveProfile) => write(async () => {
      const profile = await sendProfile(userId, input)
      return { onboarded: profile.birthdate !== null, profile }
    }),
  }
}
