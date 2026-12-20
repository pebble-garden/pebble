import { useCallback, useEffect, useInsertionEffect, useRef, useState } from 'react'
import { ApiRequestError } from '../../auth/authorizedRequest'

type Phase = 'loading' | 'ready' | 'saving' | 'unavailable' | 'conflict' | 'uncertain'
type State<Value> = { owner: string | null; snapshot: Value | null; phase: Phase; error: string }

/** How one mode's preferences are read and saved. Kept at module level, so it never changes. */
export interface PreferencesResource<Value, Save> {
  read: (signal: AbortSignal) => Promise<Value>
  save: (value: Save, owner: string, signal: AbortSignal) => Promise<Value>
  /** What the screen says when the preferences cannot be read, changed meanwhile, or a save has no confirmed outcome. */
  messages: { signedOut: string; unavailable: string; conflict: string; uncertain: string }
}

const initial = <Value>(owner: string | null, signedOut: string): State<Value> =>
  ({ owner, snapshot: null, phase: owner ? 'loading' : 'unavailable', error: owner ? '' : signedOut })

/**
 * The signed-in user's preferences for one mode, read when the screen opens and saved whole.
 * A save is sent only against the revision last read. Once a save was refused because the
 * preferences changed, or has no confirmed outcome, nothing more is saved until they are
 * read again with `reload`. A save the API refused for its content changes nothing and keeps
 * the preferences writable, with the API's reason as the error.
 */
export function usePreferencesResource<Value extends { revision: number }, Save extends { expectedRevision: number }>(
  owner: string | null,
  accountBusy: boolean,
  resource: PreferencesResource<Value, Save>,
) {
  const { signedOut, unavailable, conflict, uncertain } = resource.messages
  const [state, setState] = useState<State<Value>>(() => initial(owner, signedOut))
  const latest = useRef(state)
  // Requests made for an earlier owner, or before an unmount, are ignored when they finish.
  const generation = useRef(0), operation = useRef<AbortController | null>(null)
  const publish = useCallback((next: State<Value>) => { latest.current = next; setState(next) }, [])
  // Whom the latest render is for, and nothing once the screen is gone. A save kept from an
  // earlier render sends nothing once the owner changed or the account became busy. It is set
  // before any layout effect runs, so a child cannot slip a save in between.
  const binding = useRef<{ owner: string | null; accountBusy: boolean } | null>(null)
  useInsertionEffect(() => {
    binding.current = { owner, accountBusy }
    return () => { binding.current = null }
  }, [owner, accountBusy])

  const read = useCallback(async () => {
    if (!owner || (latest.current.owner === owner && latest.current.phase === 'saving')) return null
    operation.current?.abort()
    const epoch = generation.current, controller = new AbortController()
    operation.current = controller
    const before = latest.current.owner === owner ? latest.current : initial<Value>(owner, signedOut)
    publish({ ...before, phase: 'loading', error: '' })
    try {
      const snapshot = await resource.read(controller.signal)
      if (epoch !== generation.current) return null
      publish({ owner, snapshot, phase: 'ready', error: '' })
      return snapshot
    } catch {
      if (epoch === generation.current) publish({ ...latest.current, phase: 'unavailable', error: unavailable })
      return null
    }
  }, [owner, resource, signedOut, unavailable, publish])

  useEffect(() => {
    generation.current++
    void read()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- generation fences requests; it is not a DOM ref.
    return () => { generation.current++; operation.current?.abort() }
  }, [read])

  async function save(value: Save): Promise<Value | null> {
    const before = latest.current, bound = binding.current
    if (!owner || accountBusy || !bound || bound.owner !== owner || bound.accountBusy || before.owner !== owner || before.phase !== 'ready' || !before.snapshot) return null
    if (value.expectedRevision !== before.snapshot.revision) {
      publish({ ...before, phase: 'conflict', error: conflict })
      return null
    }
    const epoch = generation.current, controller = new AbortController()
    operation.current = controller
    publish({ ...before, phase: 'saving', error: '' })
    try {
      const snapshot = await resource.save(value, owner, controller.signal)
      if (epoch !== generation.current) return null
      publish({ owner, snapshot, phase: 'ready', error: '' })
      return snapshot
    } catch (failure) {
      if (epoch === generation.current) {
        const refused = failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && failure.code !== 'session_changed'
        if (refused && failure.code === 'revision_conflict') publish({ ...before, phase: 'conflict', error: conflict })
        else if (refused) publish({ ...before, phase: 'ready', error: failure.message })
        else publish({ ...before, phase: 'uncertain', error: uncertain })
      }
      return null
    }
  }

  const current = state.owner === owner ? state : initial<Value>(owner, signedOut)
  return {
    ...current,
    busy: current.phase === 'saving',
    loading: current.phase === 'loading',
    canWrite: !!owner && !accountBusy && current.phase === 'ready' && !!current.snapshot,
    reload: read,
    save,
  }
}
