import type { ReactNode } from 'react'
import { Button } from '../components/Button'
import { Modal } from '../components/Modal'
import { Popover } from '../components/Popover'
import { MediaImage } from '../components/loading/MediaImage'
import './Overlays.css'

type DialogProps = { title: string; children: ReactNode; onClose: () => void }

// The owner keeps the draft and can discard it on Escape, backdrop click or Close.
export function FilterPanel({ anchor, title, children, onClose, onClear, onApply, applyLabel }: DialogProps & {
  anchor: HTMLElement
  onClear?: () => void
  onApply: () => void
  applyLabel: string
}) {
  return (
    <Popover anchor={anchor} title={title} onClose={onClose}>
      <div className="ui-filter-options">{children}</div>
      <div className="ui-filter-actions">
        {onClear && <Button variant="ghost" onClick={onClear}>Clear</Button>}
        <Button fullWidth onClick={onApply}>{applyLabel}</Button>
      </div>
    </Popover>
  )
}

export function ConfirmationDialog({ title, children, confirmLabel, cancelLabel = 'Cancel', destructive, onClose, onConfirm }: DialogProps & {
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  onConfirm: () => void
}) {
  return (
    <Modal title={title} variant="confirm" close={onClose}>
      {children}
      <div className="ui-confirm-actions">
        <Button variant="secondary" onClick={onClose}>{cancelLabel}</Button>
        <Button variant={destructive ? 'destructive' : 'primary'} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Modal>
  )
}

export function PhotoViewer({ src, alt, onClose, actions }: {
  src: string
  alt: string
  onClose: () => void
  actions?: ReactNode
}) {
  return (
    <Modal title="Photo" variant="photo" close={onClose}>
      <MediaImage src={src} alt={alt} referrerPolicy="no-referrer" />
      {actions && <div className="ui-photo-actions">{actions}</div>}
    </Modal>
  )
}
