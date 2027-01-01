import type { ReactNode } from 'react'
import { Modal } from './Modal'
import './Popover.css'

export function Popover({ anchor, title, children, onClose }: {
  anchor: HTMLElement
  title: string
  children: ReactNode
  onClose: () => void
}) {
  return <Modal anchor={anchor} title={title} close={onClose}>{children}</Modal>
}
