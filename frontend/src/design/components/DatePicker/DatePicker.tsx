import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { IconButton } from '../Controls'
import './DatePicker.css'

// Dates are civil YYYY-MM-DD values. UTC arithmetic keeps them fixed across DST and time zones.
export type DateSelection = readonly [] | readonly [string] | readonly [string, string]
type Props = {
  value: DateSelection
  onChange: (dates: DateSelection) => void
  marked?: readonly string[]
  initialDay?: string
}
const full = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' })
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const iso = (day: Date) => day.toISOString().slice(0, 10)
function localDay() {
  const now = new Date()
  return iso(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())))
}

export function DatePicker({ value, onChange, marked = [], initialDay }: Props) {
  const [cursor, setCursor] = useState(() => value[0] ?? initialDay ?? localDay())
  const grid = useRef<HTMLDivElement>(null)
  // Move focus before the next key press, including when a month change replaced the grid.
  const focusDay = useRef(false)
  useLayoutEffect(() => {
    if (focusDay.current) {
      focusDay.current = false
      grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()
    }
  }, [cursor])
  const heading = useId()
  const current = new Date(cursor)
  const year = current.getUTCFullYear()
  const month = current.getUTCMonth()
  const dayNumber = current.getUTCDate()
  const date = (day: number, delta = 0) => new Date(Date.UTC(year, month + delta, day))
  const days = date(0, 1).getUTCDate()
  const offset = (date(1).getUTCDay() + 6) % 7
  const shiftMonth = (delta: number) => date(Math.min(dayNumber, date(0, delta + 1).getUTCDate()), delta)

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const weekday = (current.getUTCDay() + 6) % 7
    const steps: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday,
    }
    const next = event.key === 'PageUp' ? shiftMonth(-1) : event.key === 'PageDown' ? shiftMonth(1)
      : Object.hasOwn(steps, event.key) ? date(dayNumber + steps[event.key]) : null
    if (!next) return
    event.preventDefault()
    focusDay.current = cursor !== iso(next)
    setCursor(iso(next))
  }

  function choose(day: string) {
    setCursor(day)
    if (value.length !== 1 || value[0] === day) onChange([day])
    else onChange(day < value[0] ? [day, value[0]] : [value[0], day])
  }

  return (
    <div className="ui-calendar" role="group" aria-labelledby={heading}>
      <div className="ui-calendar-heading">
        <IconButton label="Previous month" icon="Back" onClick={() => setCursor(iso(shiftMonth(-1)))} />
        <strong id={heading} aria-live="polite">{monthName.format(current)}</strong>
        <IconButton label="Next month" icon="ChevronRight" onClick={() => setCursor(iso(shiftMonth(1)))} />
      </div>
      <div ref={grid} className="ui-calendar-days">
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(day => <span aria-hidden="true" key={day}>{day}</span>)}
        {Array.from({ length: days }, (_, i) => {
          const day = date(i + 1)
          const key = iso(day)
          const endpoint = value.some(selected => selected === key)
          const inRange = value.length === 2 && value[0] < key && key < value[1]
          const hasEvents = marked.includes(key)
          return <button key={key} type="button" aria-label={full.format(day) + (hasEvents ? ', has events' : '')}
            style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
            aria-pressed={endpoint || inRange} data-endpoint={endpoint} data-marked={hasEvents}
            tabIndex={cursor === key ? 0 : -1} onFocus={() => setCursor(key)}
            onKeyDown={navigate} onClick={() => choose(key)}>{i + 1}</button>
        })}
      </div>
    </div>
  )
}
