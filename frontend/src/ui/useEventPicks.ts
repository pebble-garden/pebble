import { useCallback, useEffect, useRef, useState } from 'react'
import type { LiveEvent } from '../../../shared/events'
import type { Message } from '../../../shared/messaging'
import { useCachedLoad } from '../data/useCachedLoad'
import { eventLinkId, eventMessageBody, eventPicksRequest } from '../features/events/picks'
import { messaging } from '../features/messaging/client'
import { getEvent } from '../features/events/client'

/** Picks for a direct chat. Failures stay quiet: the chat works without them. */
export function useEventPicks(conversationId: string) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  const load = useCallback((signal: AbortSignal) => eventPicksRequest(conversationId, signal), [conversationId])
  const picks = useCachedLoad(load, ['event-picks', conversationId], 60_000, { refetchOnWindowFocus: true, refetchInterval: 60_000 })
  return picks.error ? [] : (picks.value?.picks ?? []).filter(pick => eventCanBeSuggested(pick.event, now))
}

export function eventCanBeSuggested(event: LiveEvent, now = Date.now()) {
  return event.status === 'active' && Date.parse(event.startsAt ?? '') > now
}

/** Event ids already shared in this chat, with who shared each one first. */
export function sharedEvents(messages: readonly Message[], me: string) {
  const shared = new Map<string, 'me' | 'peer'>()
  for (const message of messages) {
    const id = eventLinkId(message.body)
    if (id && !shared.has(id)) shared.set(id, message.senderId === me ? 'me' : 'peer')
  }
  return shared
}

type SendState = { eventId: string; requestId: string; status: 'pending' | 'failed'; body?: string; error?: string }
/** Sends an event as one chat message. A retry of the same event reuses its request ID. */
export function useEventPickSend(conversationId: string, canSend: boolean, sent: () => void) {
  const [state, setState] = useState<SendState | null>(null)
  const live = useRef(true)
  const pending = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const send = useCallback(async (event: LiveEvent) => {
    if (!canSend || pending.current) return
    pending.current = true
    const requestId = state?.eventId === event.id ? state.requestId : crypto.randomUUID()
    let body = state?.eventId === event.id ? state.body : undefined
    setState({ eventId: event.id, requestId, body, status: 'pending' })
    try {
      const fresh = await getEvent(event.id)
      if (!fresh || !eventCanBeSuggested(fresh)) {
        if (live.current) setState({ eventId: event.id, requestId, body, status: 'failed', error: 'This event is no longer available to send. Choose another idea.' })
        return
      }
      if (!live.current) return
      // An unconfirmed write must retain its exact payload as well as its ID,
      // even if the live event's title or time changes before an explicit retry.
      body ??= eventMessageBody(fresh)
      await messaging.send(conversationId, { body, requestId })
      if (!live.current) return
      setState(null)
      sent()
    } catch {
      if (live.current) setState({ eventId: event.id, requestId, body, status: 'failed', error: 'That event wasn’t sent. Try again.' })
    } finally { pending.current = false }
  }, [canSend, conversationId, sent, state])
  return { send, pendingId: state?.status === 'pending' ? state.eventId : null, failedId: state?.status === 'failed' ? state.eventId : null, error: state?.error ?? '' }
}
export type EventPickSender = ReturnType<typeof useEventPickSend>
