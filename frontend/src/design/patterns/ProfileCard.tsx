import type { ReactNode } from 'react'
import { MediaImage } from '../components/loading/MediaImage'
import './ProfileCard.css'

type ProfileContent =
  | { kind: 'prompt'; prompt: string; answer: string }
  | { kind: 'photo'; src: string; alt: string; caption?: string }
  | { kind: 'event'; title: string; detail: string; artwork: ReactNode }

export function ProfileCard(props: ProfileContent & { onOpen?: () => void }) {
  const content = props.kind === 'prompt' ? (
    <span className="ui-answer" data-length={props.answer.length > 110 ? 'long' : props.answer.length > 70 ? 'medium' : 'short'}>
      <span>{props.prompt}</span>
      <strong>{props.answer}</strong>
    </span>
  ) : props.kind === 'photo' ? (
    <>
      <MediaImage src={props.src} alt={props.alt} referrerPolicy="no-referrer" />
      {props.caption && <span className="ui-card-caption">{props.caption}</span>}
    </>
  ) : (
    <>
      {props.artwork}
      <span className="ui-card-caption"><strong>{props.title}</strong>{props.detail}</span>
    </>
  )
  return props.onOpen
    ? <button className="ui-profile-card" type="button" onClick={props.onOpen}>{content}</button>
    : <div className="ui-profile-card">{content}</div>
}
