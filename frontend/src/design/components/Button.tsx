import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { BusyLabel } from './FeedbackUi'

type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'small' | 'medium' | 'large'
  loading?: boolean
  loadingText?: string
  fullWidth?: boolean
}

const variants = { primary: '', secondary: 'light', ghost: 'ghost', destructive: 'btn-destructive' }

export function Button({
  variant = 'primary', size = 'medium', fullWidth, loading, loadingText,
  className, children, type = 'button', disabled, ...props
}: ButtonProps) {
  const classes = ['btn', variants[variant], size !== 'medium' && size, fullWidth && 'btn-block', className]
  return (
    <button
      type={type}
      className={classes.filter(Boolean).join(' ')}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      <BusyLabel busy={!!loading} busyText={loadingText}>{children}</BusyLabel>
    </button>
  )
}

// Existing callers pass a boolean for secondary actions.
export function ActionButton({ secondary, ...props }: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  secondary?: boolean
}) {
  return <Button variant={secondary ? 'secondary' : 'primary'} {...props} />
}
