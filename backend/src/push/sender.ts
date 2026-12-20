import type { PushKind } from '../../../shared/push.js'

/** What a phone shows, and the kind the app reads when the notification is tapped. */
export interface PushMessage {
  kind: PushKind
  title: string
  body: string
}

// The push service and lock screens see this text, so it never names anyone or quotes a message.
const texts: Record<PushKind, { title: string, body: string }> = {
  message: { title: 'New message', body: 'Open Pebble to read it.' },
  connection_request: { title: 'New connection request', body: 'Someone would like to connect.' },
  connection_accepted: { title: 'Request accepted', body: 'Someone accepted your connection request.' },
}

export const messageFor = (kind: PushKind): PushMessage => ({ kind, ...texts[kind] })

/**
 * What became of one notification for one device: the push service took it, no longer knows the
 * device, or could not take it now. `reason` is for the log.
 */
export type SendResult = { outcome: 'sent' | 'unregistered' } | { outcome: 'retry', reason: string }

/** Hands notifications to a push service. The dispatcher is its only caller. */
export interface PushSender {
  /**
   * Sends one notification to one device. Rejects when the push service cannot be asked at all:
   * it is out of reach, or it turns this server away.
   */
  send(token: string, message: PushMessage): Promise<SendResult>
}
