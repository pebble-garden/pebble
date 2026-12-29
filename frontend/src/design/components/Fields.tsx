import { useId, type ComponentPropsWithoutRef, type ReactNode } from 'react'

type InputProps = ComponentPropsWithoutRef<'input'> & {
  label: ReactNode
  hint?: ReactNode
  error?: string
  type?: 'text' | 'search' | 'url' | 'tel' | 'email' | 'password' | 'number'
}

export function Input({ label, hint, error, 'aria-describedby': description, ...props }: InputProps) {
  const id = useId()
  const describedBy = [description, hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <label>
      <span id={id}>{label}</span>
      {hint && <> <small className="field-hint" id={`${id}-hint`}>{hint}</small></>}
      <input aria-labelledby={id} aria-describedby={describedBy || undefined} aria-invalid={error ? true : undefined} {...props} />
      {error && <span role="alert" className="account-error" id={`${id}-error`}>{error}</span>}
    </label>
  )
}

type ToggleProps = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'role'> & { label: ReactNode }

export function Toggle({ label, ...props }: ToggleProps) {
  return (
    <label className="settings-switch">
      <span>{label}</span>
      <input type="checkbox" role="switch" {...props} />
    </label>
  )
}

type ChipProps = Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'aria-pressed'> & { selected: boolean }

export function Chip({ selected, className = '', ...props }: ChipProps) {
  return (
    <button
      type="button"
      className={`chip${selected ? ' selected' : ''} ${className}`.trim()}
      aria-pressed={selected}
      {...props}
    />
  )
}
