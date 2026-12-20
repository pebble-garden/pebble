import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { RealtimeEventSchema, type TypingEvent } from '../../../../shared/realtime'
import { ApiRequestError } from '../../auth/authorizedRequest'
import { openRealtimeSocket } from '../../auth/realtime-socket'

const messagingKeys = new Set(['inbox', 'activity', 'message-history', 'connections'])
const RETRY_FIRST_MS = 1_000
const RETRY_MAX_MS = 30_000

const Frame = z.object({ type: z.literal('event') }).and(RealtimeEventSchema)

function parse(data: unknown): unknown {
  try { return JSON.parse(String(data)) } catch { return null }
}

/**
 * Keeps the realtime socket open while a messaging screen is. `changed` refreshes the display
 * reads; typing flags expire in memory. The API still owns permissions, content, read
 * acknowledgements and sends.
 *
 * Events are not kept for a socket that is away, so everything is read again each time one
 * opens. A socket that closes is replaced, with waits that grow while the API cannot be reached;
 * `error` is set once an attempt has failed and cleared when one succeeds. `reconnect` tries
 * again at once. Nothing is retried after the session has ended.
 */
export function useMessagingRealtime(userId: string) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [typing, setTyping] = useState<{ owner: string; peers: (TypingEvent & { expires: number })[] }>({ owner: userId, peers: [] })
  useEffect(() => {
    if (!typing.peers.length) return
    const timer = setTimeout(() => setTyping(value => ({ ...value, peers: value.peers.filter(peer => peer.expires > Date.now()) })),
      Math.max(0, Math.min(...typing.peers.map(peer => peer.expires)) - Date.now()))
    return () => clearTimeout(timer)
  }, [typing])
  const reconnect = useCallback(() => setAttempt(value => value + 1), [])
  useEffect(() => {
    let active = true, dirty = false, running = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const visible = () => document.visibilityState !== 'hidden'
    const filters = { predicate: (query: { queryKey: readonly unknown[] }) => messagingKeys.has(String(query.queryKey[0])) }

    const flush = async () => {
      if (!active || running || !visible()) return
      running = true
      try {
        while (active && dirty && visible()) {
          dirty = false
          // An event can arrive during the initial history read. Wait for that
          // read, then fetch again so its older snapshot cannot swallow the event.
          await Promise.allSettled(client.getQueryCache().findAll(filters).map(query => query.promise))
          if (!active) return
          if (!visible()) { dirty = true; return }
          await client.invalidateQueries(filters, { cancelRefetch: false })
        }
      } finally { running = false }
    }
    const refresh = () => {
      dirty = true
      if (!active || running || timer !== undefined) return
      // A send also updates its sender's read sequence; combine that burst.
      timer = setTimeout(() => { timer = undefined; void flush() }, 30)
    }

    // Either a socket is open, or an attempt to open one is under way, or `retry` waits to make one.
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const leaving = new AbortController()
    function retryLater() {
      // Spread out, so that the sockets one API instance drops do not all come back in the same instant.
      const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** failures) * (0.5 + Math.random() / 2)
      failures += 1
      retry = setTimeout(connect, wait)
    }
    function connect() {
      retry = undefined
      openRealtimeSocket(leaving.signal).then(opened => {
        if (!active) return opened.close()
        socket = opened
        failures = 0
        setError('')
        // Whatever was sent before this socket opened never reached it.
        refresh()
        opened.addEventListener('message', message => {
          const frame = Frame.safeParse(parse(message.data))
          if (!active || !frame.success) return
          if (frame.data.event === 'changed') return refresh()
          const event = frame.data.data
          if (!visible() || event.userId === userId) return
          setTyping(value => {
            const peers = (value.owner === userId ? value.peers : []).filter(peer => peer.expires > Date.now() &&
              !(peer.conversationId === event.conversationId && peer.userId === event.userId))
            return { owner: userId, peers: event.typing ? [...peers.slice(-63), { ...event, expires: Date.now() + 5000 }] : peers }
          })
        })
        opened.addEventListener('close', () => {
          if (!active) return
          socket = undefined
          setTyping({ owner: userId, peers: [] })
          retryLater()
        })
      }, (failure: unknown) => {
        if (!active) return
        // The session has ended and the app is signing out: there is nothing to come back to.
        if (failure instanceof ApiRequestError && failure.code === 'unauthenticated') return
        setError('Live updates are unavailable.')
        setTyping({ owner: userId, peers: [] })
        retryLater()
      })
    }
    const foreground = () => {
      setTyping(value => ({ owner: userId, peers: visible() && value.owner === userId ? value.peers.filter(peer => peer.expires > Date.now()) : [] }))
      if (!visible()) return
      refresh()
      // Back in front or back online: the rest of a long wait is not sat out.
      if (retry !== undefined) { clearTimeout(retry); connect() }
    }
    connect()
    window.addEventListener('focus', foreground)
    window.addEventListener('online', foreground)
    document.addEventListener('visibilitychange', foreground)
    return () => {
      active = false
      clearTimeout(timer)
      clearTimeout(retry)
      window.removeEventListener('focus', foreground)
      window.removeEventListener('online', foreground)
      document.removeEventListener('visibilitychange', foreground)
      leaving.abort()
      socket?.close()
    }
  }, [client, userId, attempt])
  return { error, reconnect, typing: typing.owner === userId ? typing.peers : [] }
}
