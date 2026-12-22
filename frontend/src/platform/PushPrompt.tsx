import { useEffect, useRef, useState } from 'react'
import { Modal } from '../ui/common'
import { enablePush, isPushEnabled, markPushPromptSeen, pushAvailable, pushPromptSeen } from './push'

// The app keys this component by account so a pending permission request cannot
// carry over to another person on the same phone.
export default function PushPrompt({ userId }: { userId: string }) {
  const [open, setOpen] = useState(() => pushAvailable() && !isPushEnabled(userId) && !pushPromptSeen(userId))
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed' | 'denied'>('idle')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  if (!open) return null

  function close() {
    pending.current?.abort()
    markPushPromptSeen(userId)
    setOpen(false)
  }

  async function turnOn() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setStatus('busy')
    const result = await enablePush(userId, controller.signal)
    if (controller.signal.aborted) return
    pending.current = null
    if (result === 'enabled') close()
    else if (result === 'denied') {
      markPushPromptSeen(userId)
      setStatus('denied')
    } else setStatus('failed')
  }

  return <Modal variant="sheet" title="Turn on notifications?" close={close}>
    <div style={{ display: 'grid', gap: 12 }}>
      <p>Get alerts for messages and connection requests. Names and message previews stay private.</p>
      {status === 'failed' && <p role="alert">Couldn’t connect. Try again here or later in Settings.</p>}
      {status === 'denied'
        ? <p role="status">Notifications are off. You can allow them in your phone settings and turn them on in Pebble later.</p>
        : <button className="btn" disabled={status === 'busy'} onClick={turnOn}>
            {status === 'busy' ? 'Turning on…' : status === 'failed' ? 'Try again' : 'Turn on notifications'}
          </button>}
      <button className="btn light" onClick={close}>{status === 'denied' ? 'Done' : 'Not now'}</button>
    </div>
  </Modal>
}
