import { useEffect, useId, useRef, useState } from 'react'
import { AvailabilityWindowSchema, type AvailabilityWindow } from '../../../shared/schedule'
import { scheduleClient as client } from '../features/matchmaking/schedule-client'
import { ActionButton, ErrorMessage } from './common'

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MIDNIGHT = '24:00:00'
const WINDOW_LIMIT = 56

const same = (a: AvailabilityWindow[], b: AvailabilityWindow[]) => JSON.stringify(a) === JSON.stringify(b)

// What is wrong with each window, or '' when it can be saved.
function problems(windows: AvailabilityWindow[]) {
  return windows.map((window, index) => {
    if (!AvailabilityWindowSchema.safeParse(window).success) return 'Choose valid times, with the end after the start.'
    const overlap = windows.findIndex((other, i) => i !== index && AvailabilityWindowSchema.safeParse(other).success
      && window.dayOfWeek === other.dayOfWeek && window.startTime < other.endTime && other.startTime < window.endTime)
    return overlap === -1 ? '' : `This time overlaps time ${overlap + 1} on ${weekdays[window.dayOfWeek]}.`
  })
}

/**
 * The user's weekly free times, in their schedule's time zone. They load on their own and are
 * saved together with their own button, apart from the time zone and the sharing choice.
 */
export function FreeTimes({ disabled, onSaved }: { disabled: boolean; onSaved: () => void }) {
  const errorId = useId()
  const [saved, setSaved] = useState<AvailabilityWindow[] | null>(null)
  const [draft, setDraft] = useState<AvailabilityWindow[]>([])
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  const controller = useRef<AbortController | null>(null)

  async function load() {
    controller.current?.abort()
    const abort = new AbortController(); controller.current = abort
    setBusy(true); setError(''); setMessage('')
    try {
      const { windows } = await client.windows(abort.signal)
      if (abort.signal.aborted) return
      setSaved(windows); setDraft(windows)
    } catch {
      if (!abort.signal.aborted) setError('Your free times couldn’t be loaded.')
    } finally { if (!abort.signal.aborted) setBusy(false) }
  }
  useEffect(() => {
    queueMicrotask(() => void load())
    return () => controller.current?.abort()
  }, [])

  const errors = problems(draft)
  const changed = !!saved && !same(saved, draft)
  const locked = disabled || busy || !saved

  async function save() {
    if (locked || !changed || errors.some(Boolean)) return
    const abort = new AbortController(); controller.current = abort
    setBusy(true); setError(''); setMessage('')
    try {
      const { windows } = await client.saveWindows(draft, abort.signal)
      if (abort.signal.aborted) return
      setSaved(windows); setDraft(windows); setMessage('Free times saved.'); onSaved()
    } catch (failure) {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : 'Your free times couldn’t be saved.')
    } finally { if (!abort.signal.aborted) setBusy(false) }
  }

  const update = (index: number, change: Partial<AvailabilityWindow>) =>
    setDraft(draft.map((window, i) => i === index ? { ...window, ...change } : window))

  return <>
    <fieldset className="free-times" disabled={locked}>
      <legend>Your usual week</legend>
      {saved && !draft.length && <p className="account-note">Add times that usually work for you.</p>}
      {draft.map((window, index) => <div className="availability-inputs" key={index}>
        <label>Day
          <select value={window.dayOfWeek} onChange={event => update(index, { dayOfWeek: Number(event.target.value) })}>
            {weekdays.map((name, day) => <option key={name} value={day}>{name}</option>)}
          </select>
        </label>
        <label>From
          <input type="time" required aria-invalid={!!errors[index]} aria-describedby={errors[index] ? `${errorId}-${index}` : undefined}
            value={window.startTime.slice(0, 5)} onChange={event => update(index, { startTime: `${event.target.value}:00` })}/>
        </label>
        <label>Until
          <input type="time" required aria-invalid={!!errors[index]} aria-describedby={errors[index] ? `${errorId}-${index}` : undefined}
            disabled={window.endTime === MIDNIGHT} value={window.endTime === MIDNIGHT ? '00:00' : window.endTime.slice(0, 5)}
            onChange={event => update(index, { endTime: `${event.target.value}:00` })}/>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={window.endTime === MIDNIGHT}
            onChange={event => update(index, { endTime: event.target.checked ? MIDNIGHT : '23:00:00' })}/>
          <span>Ends at midnight</span>
        </label>
        <ActionButton secondary onClick={() => setDraft(draft.filter((_, i) => i !== index))}>Remove</ActionButton>
        {errors[index] && <p className="error availability-error" role="alert" id={`${errorId}-${index}`}>{errors[index]}</p>}
      </div>)}
      <div className="row wrap">
        <ActionButton secondary disabled={draft.length >= WINDOW_LIMIT}
          onClick={() => setDraft([...draft, { dayOfWeek: 1, startTime: '12:00:00', endTime: '17:00:00' }])}>Add a time</ActionButton>
        <ActionButton disabled={!changed || errors.some(Boolean)} onClick={() => void save()}>{busy && saved ? 'Saving…' : 'Save free times'}</ActionButton>
      </div>
    </fieldset>
    {busy && !saved && <p role="status">Loading your free times…</p>}
    {message && <p role="status">{message}</p>}
    <ErrorMessage>{error}</ErrorMessage>
    {error && !saved && <ActionButton secondary onClick={() => void load()}>Reload free times</ActionButton>}
  </>
}
