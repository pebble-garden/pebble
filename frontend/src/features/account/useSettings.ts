import { useCallback, useEffect, useRef, useState } from 'react'
import { sameSettings, type Settings, type SettingsValues } from '../../../../shared/settings'
import { ApiRequestError } from '../../auth/authorizedRequest'
import { readSettings, saveSettings } from './settings-client'

type State = {
  userId: string
  /** What the API last confirmed. */
  saved: Settings | null
  /** A change being saved, or one whose save failed: it stays on screen until a reload. */
  draft: SettingsValues | null
  /** `stale` means what is on screen may not be what is saved: only a reload leads on. */
  status: 'loading' | 'ready' | 'saving' | 'stale'
  error: string
}

const unread = (userId: string): State => ({ userId, saved: null, draft: null, status: 'loading', error: '' })

const UNREAD = 'Detailed preferences are unavailable. Last confirmed values, if any, are kept. Reload saved preferences before saving.'
const CHANGED = 'Saved preferences changed. Reload saved preferences to replace this draft before saving.'
const UNCONFIRMED = 'Detailed preferences save could not be confirmed. Reload saved preferences to reconcile before saving again.'

/**
 * A user's settings, read once per user and saved a change at a time.
 *
 * `settings` is what to show: null until the first read. `save` sends the confirmed settings with
 * the given switches changed and resolves true once the API has stored exactly that. After a
 * failed read, a conflict or a save without a clear answer, `canWrite` stays false until `reload`
 * has read the settings again.
 */
export function useSettings(userId: string) {
  const [state, setState] = useState(() => unread(userId))
  // The state as of the last publish: a callback decides on what is true now, not on what was
  // true in the render that made it.
  const latest = useRef(state)
  // Each read or save takes a turn; an answer is used only if no later turn has begun.
  const turns = useRef(0)
  const reading = useRef<AbortController | null>(null)
  const publish = useCallback((next: State) => { latest.current = next; setState(next) }, [])

  const read = useCallback(async () => {
    const turn = ++turns.current
    const controller = new AbortController()
    reading.current = controller
    const before = latest.current.userId === userId ? latest.current : unread(userId)
    publish({ ...before, status: 'loading', error: '' })
    try {
      const saved = await readSettings(userId, controller.signal)
      if (turns.current === turn) publish({ userId, saved, draft: null, status: 'ready', error: '' })
    } catch {
      if (turns.current === turn) publish({ ...before, status: 'stale', error: UNREAD })
    }
  }, [userId, publish])

  useEffect(() => {
    void read()
    // A save that is under way is left to finish; only its answer is dropped.
    return () => { turns.current += 1; reading.current?.abort() }
  }, [read])

  const reload = useCallback(() => {
    const { status } = latest.current
    if (latest.current.userId === userId && (status === 'ready' || status === 'stale')) void read()
  }, [userId, read])

  const save = useCallback(async (changes: Partial<SettingsValues>) => {
    const before = latest.current
    if (before.userId !== userId || before.status !== 'ready' || !before.saved) return false
    const turn = ++turns.current
    const settings = { ...before.saved.settings, ...changes }
    const expectedRevision = before.saved.revision
    publish({ ...before, draft: settings, status: 'saving', error: '' })
    try {
      const saved = await saveSettings(userId, { expectedRevision, settings })
      if (turns.current !== turn) return false
      if (saved.revision !== expectedRevision + 1 || !sameSettings(saved.settings, settings)) {
        publish({ ...before, draft: settings, status: 'stale', error: UNCONFIRMED })
        return false
      }
      publish({ userId, saved, draft: null, status: 'ready', error: '' })
      return true
    } catch (failure) {
      if (turns.current !== turn) return false
      const refusal = failure instanceof ApiRequestError ? failure : null
      // A refusal for saving too often changed nothing: the switch goes back and may be tried again.
      if (refusal?.code === 'rate_limited') publish({ ...before, error: refusal.message })
      else publish({ ...before, draft: settings, status: 'stale', error: refusal?.code === 'revision_conflict' ? CHANGED : UNCONFIRMED })
      return false
    }
  }, [userId, publish])

  const current = state.userId === userId ? state : unread(userId)
  return {
    settings: current.draft ?? current.saved?.settings ?? null,
    loading: current.status === 'loading',
    error: current.error,
    canWrite: current.status === 'ready' && current.saved !== null,
    reload,
    save,
  }
}
