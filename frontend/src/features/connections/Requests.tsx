import { PersonPhoto } from '../account/PersonPhoto'
import { canShowDating } from '../account/age-visibility'
import { PullToRefresh } from '../../platform/PullToRefresh'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { connections } from './client'
import { personName } from './person'
import { useAction } from '../../data/request-hooks'
import { useCachedLoad } from '../../data/useCachedLoad'
import { ActionButton, EmptyState, ErrorMessage, Icon, ResourceState, PageSkeleton } from '@pebble/ui'
import { useCurrent } from '../../auth/current'
import { SafetyActions } from '../account/Safety'
import { SentRequests } from './SentRequests'
import { useMessagingRealtime } from '../messaging/useMessagingRealtime'

export function Requests() {
  const current = useCurrent(), navigate = useNavigate(), action = useAction()
  const realtime = useMessagingRealtime(current.session.user.id)
  const people = useCachedLoad(useCallback(async signal => {
    const [incoming, sent] = await Promise.all([connections.incoming(signal), connections.sent(signal)])
    return { incoming, sent }
  }, []), ['connections', 'requests'], 0)
  const [uncertain, setUncertain] = useState(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  async function respond(id: string, accept: boolean) {
    if (uncertain || people.refreshing || people.error) return
    await action.run(async () => {
      setUncertain(true)
      let conversationId: string | null = null
      if (accept) ({ conversationId } = await connections.accept(id))
      else await connections.decline(id)
      window.dispatchEvent(new Event('pebble:activity-changed'))
      window.dispatchEvent(new Event('pebble:matching-changed'))
      if (!live.current) return
      setUncertain(false)
      people.reload()
      if (conversationId) navigate(`/messages/chat?conversation=${encodeURIComponent(conversationId)}`)
    })
  }
  async function reconcile() {
    await action.run(async () => {
      // Confirm the current state with a read before allowing another mutation.
      await connections.incoming()
      if (!live.current) return
      setUncertain(false)
      people.reload()
      window.dispatchEvent(new Event('pebble:activity-changed'))
    })
  }
  const sections = [
    { mode: 'friends', title: 'Friends', icon: 'Friends', people: people.value?.incoming.filter(request => request.mode === 'friends') ?? [] },
    { mode: 'dating', title: 'Dating', icon: 'Dating', people: people.value?.incoming.filter(request => request.mode === 'dating') ?? [] },
    { mode: 'earlier', title: 'Earlier requests', icon: 'Activity', people: people.value?.incoming.filter(request => !request.mode) ?? [] },
  ]
  return <main className="requests-page">
    <header className="requests-header">
      <h1>Requests</h1>
      <Link className="round requests-close" to="/messages" aria-label="Close requests"><Icon name="Skip" /></Link>
    </header>
    <ErrorMessage>{action.error}</ErrorMessage>
    <ResourceState loading={people.loading} error={people.error || realtime.error} reload={() => { people.reload(); if (realtime.error) realtime.reconnect() }} skeleton={<PageSkeleton view="list" label="Loading requests"/>}/>
    {uncertain && !action.busy && <div className="requests-reconcile"><p role="status">The response could not be confirmed. Reload requests before trying again.</p><ActionButton secondary onClick={() => void reconcile()}>Reload requests</ActionButton></div>}
    <PullToRefresh onRefresh={people.reload} label="Refreshing requests"/>
    {people.value && people.value.incoming.length === 0 && <EmptyState icon="AddFriend" title="No pending requests." text="When someone wants to connect, they’ll show up here." action={<Link className="btn" to="/matchmaking">Go to Discover</Link>}/>}
    {people.value && people.value.incoming.length > 0 && sections.filter(section => section.mode !== 'dating' || canShowDating(current.account?.profile?.birthdate)).filter(section => section.mode !== 'earlier' || section.people.length > 0).map(section => <details className={`requests-group ${section.mode}`} key={section.mode} open>
      <summary><Icon name={section.icon} /><span>{section.title}</span><span className="request-count">{section.people.length}</span><span className="requests-chevron" aria-hidden="true">⌄</span></summary>
      {section.people.length === 0 && <p className="muted requests-group-empty">No pending {section.title.toLowerCase()} {section.mode === 'dating' ? 'likes' : 'requests'}.</p>}
      {section.mode === 'earlier' && <p className="muted requests-group-empty">The original mode wasn’t recorded for these older requests.</p>}
      {section.people.map(({ person, mode }) => <section className="request-entry" aria-label={`Request from ${personName(person)}`} key={person.id}>
      <div className="request-profile">
        <PersonPhoto photoId={person.photoId} name={personName(person)} />
        <div className="request-copy"><h2>{personName(person)}</h2><p>{mode === 'friends' ? 'Friends request' : mode === 'dating' ? 'Dating interest' : 'Request'}</p></div>
        <SafetyActions id={person.id} name={personName(person)} iconOnly />
      </div>
      <div className="request-actions">
        {/* eslint-disable-next-line react-hooks/refs -- respond reads the mounted ref only after a click/network response, never during render. */}
        <ActionButton disabled={action.busy || uncertain || people.refreshing} onClick={() => void respond(person.id, true)}>{mode === 'dating' ? 'Like back' : 'Accept'}</ActionButton>
        <ActionButton secondary disabled={action.busy || uncertain || people.refreshing} onClick={() => void respond(person.id, false)}>Decline</ActionButton>
      </div>
    </section>)}
    </details>)}
    {people.value && <SentRequests sent={people.value.sent} disabled={uncertain} changed={() => { window.dispatchEvent(new Event('pebble:activity-changed')); window.dispatchEvent(new Event('pebble:matching-changed')); people.reload() }}/>}
  </main>
}
