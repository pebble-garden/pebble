import { useId, useRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { Icon } from '../icons/Icon'
import './Controls.css'

type IconButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'aria-label' | 'children'> & {
  icon: string
  label: string
  tone?: 'plain' | 'quiet' | 'primary'
}

export function IconButton({ label, icon, tone = 'plain', className = '', type = 'button', ...button }: IconButtonProps) {
  return (
    <button {...button} type={type} aria-label={label} data-tone={tone} className={`ui-icon-button ${className}`.trim()}>
      <Icon name={icon} />
    </button>
  )
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' }) {
  return <span className="ui-badge" data-tone={tone}>{children}</span>
}

export function Dropdown({ label, id, ...select }: ComponentPropsWithoutRef<'select'> & { label: string }) {
  const fallback = useId()
  const control = id ?? fallback
  return <><label htmlFor={control}>{label}</label><select {...select} id={control} /></>
}

type SearchProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'value' | 'onChange' | 'defaultValue'> & {
  label: string
  value: string
  onChange: (query: string) => void
}

export function SearchBar({ label, value, onChange, ...input }: SearchProps) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <div className="ui-search">
      <Icon name="Search" />
      <input {...input} type="search" ref={field} aria-label={label} value={value}
        placeholder={input.placeholder ?? label} onChange={event => onChange(event.currentTarget.value)} />
      {value && !input.readOnly && <IconButton icon="Skip" label="Clear search" disabled={input.disabled}
        onClick={() => { onChange(''); field.current?.focus() }} />}
    </div>
  )
}

type Segments<T extends string> = {
  label: string
  options: readonly { value: T; label: string; disabled?: boolean }[]
  value: NoInfer<T>
  onChange: (value: T) => void
}

export function SegmentedControl<T extends string>({ label, options, value, onChange }: Segments<T>) {
  const name = useId()
  const index = options.findIndex(option => value === option.value)
  return (
    <div role="radiogroup" aria-label={label} className="ui-segments">
      {index >= 0 && <span aria-hidden="true" className="ui-segment-thumb" style={{
        width: `${100 / options.length}%`, transform: `translateX(${index * 100}%)`,
      }} />}
      {options.map(option => (
        <label key={option.value}>
          <input className="sr-only" type="radio" name={name} checked={value === option.value}
            disabled={option.disabled} value={option.value} onChange={() => onChange(option.value)} />
          {option.label}
        </label>
      ))}
    </div>
  )
}
