import type { ReactNode } from 'react'
import { Avatar } from '../components/Avatar'
import { Icon } from '../icons/Icon'
import './Rows.css'

type Person = { name: string; url?: string | null }
type RowProps = { children: ReactNode; onOpen?: () => void }

function Row({ children, onOpen }: RowProps) {
  return onOpen
    ? <button className="ui-row" type="button" onClick={onOpen}>{children}</button>
    : <div className="ui-row">{children}</div>
}

export function PersonRow({ name, url, detail, trailing, onOpen }: Person & {
  detail?: string
  trailing?: ReactNode
  onOpen?: () => void
}) {
  return (
    <Row onOpen={onOpen}>
      <span className="ui-row-avatar" aria-hidden="true"><Avatar name={name} url={url} /></span>
      <span className="ui-row-copy">
        <strong>{name}</strong>
        {detail && <span>{detail}</span>}
      </span>
      {trailing}
    </Row>
  )
}

// Only provide people the viewer may see. A public count has no people array.
export function AvatarGroup({ people = [], count, label = 'going' }: {
  people?: readonly Person[]
  count: number
  label?: string
}) {
  return (
    <span className="ui-face-group">
      {people.slice(0, Math.min(4, count)).map((person, index) =>
        <Avatar key={index} name={person.name} url={person.url} />)}
      <span>{count} {label}</span>
    </span>
  )
}

export function EventRow({ title, time, place, organizer, logo, artwork, status, onOpen }: {
  title: string
  time: string
  place: string
  organizer: string
  logo?: ReactNode
  artwork?: ReactNode
  status?: ReactNode
  onOpen?: () => void
}) {
  return (
    <Row onOpen={onOpen}>
      <span className="ui-event-art" aria-hidden="true">{artwork ?? <Icon name="Events" />}</span>
      <span className="ui-row-copy">
        <strong>{title}</strong>
        <span><Icon name="Clock" />{time}</span>
        <span><Icon name="Location" />{place}</span>
        <span><span className="ui-group-mark" aria-hidden="true">{logo ?? organizer.slice(0, 1)}</span>{organizer}</span>
        {status}
      </span>
    </Row>
  )
}
