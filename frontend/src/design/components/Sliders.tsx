import { useId } from 'react'
import './Sliders.css'

type Scale = {
  label: string
  min: number
  max: number
  disabled?: boolean
  format?: (value: number) => string
}

export function Slider({ label, min, max, value, disabled, format = String, onChange }: Scale & {
  value: number
  onChange: (next: number) => void
}) {
  const id = useId()
  return (
    <div className="ui-slider">
      <div><label htmlFor={id}>{label}</label><output htmlFor={id}>{format(value)}</output></div>
      <input id={id} type="range" min={min} max={max} disabled={disabled} value={value}
        aria-valuetext={format(value)} onChange={event => onChange(event.currentTarget.valueAsNumber)} />
    </div>
  )
}

type Range = readonly [number, number]

export function RangeSlider({ label, min, max, value, minGap = 1, disabled, format = String, onChange }: Scale & {
  value: Range
  minGap?: number
  onChange: (next: [number, number]) => void
}) {
  const [low, high] = value
  const percent = (point: number) => 100 * (point - min) / (max - min)
  return (
    <div className="ui-slider" role="group" aria-label={label}>
      <div><strong>{label}</strong><output>{format(low)}–{format(high)}</output></div>
      <div className="ui-range">
        <div className="ui-range-track" aria-hidden="true">
          <span style={{ left: `${percent(low)}%`, right: `${100 - percent(high)}%` }} />
        </div>
        <input type="range" aria-label={`Minimum ${label.toLowerCase()}`} aria-valuemax={high - minGap}
          min={min} max={max} value={low} disabled={disabled} aria-valuetext={format(low)}
          onChange={event => onChange([Math.min(event.currentTarget.valueAsNumber, high - minGap), high])} />
        <input type="range" aria-label={`Maximum ${label.toLowerCase()}`} aria-valuemin={low + minGap}
          min={min} max={max} value={high} disabled={disabled} aria-valuetext={format(high)}
          onChange={event => onChange([low, Math.max(event.currentTarget.valueAsNumber, low + minGap)])} />
      </div>
    </div>
  )
}
