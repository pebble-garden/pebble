import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Icon } from '../icons/Icon'
import { Avatar } from '../components/Avatar'
import './Page.css'

export function Page({ children, navigation }: { children: ReactNode; navigation?: ReactNode }) {
  return <div className="ui-page"><div className="ui-page-content">{children}</div>{navigation}</div>
}

export function PageHeader({ title, leading, actions }: { title: ReactNode; leading?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="ui-page-header">
      {leading}
      <h1>{title}</h1>
      {actions}
    </header>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return <section className="ui-section" aria-labelledby={id}><h2 id={id}>{title}</h2>{children}</section>
}

// An icon name, or a drawing of your own.
type Destination = { label: string; href: string; icon: ReactNode; unread?: number; photo?: string | null }

export function BottomNavigation({ items, current }: { items: readonly Destination[]; current: string }) {
  return (
    <nav className="ui-bottom-navigation" aria-label="Main">
      {items.map(({ label, href, icon, unread, photo }) => (
        <Link key={href} to={href} aria-current={href === current ? 'page' : undefined}
          aria-label={unread ? `${label}, ${unread} unread` : label}>
          {photo ? <Avatar name={label} url={photo} /> : typeof icon === 'string' ? <Icon name={icon} /> : icon}
          {!!unread && <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
        </Link>
      ))}
    </nav>
  )
}
