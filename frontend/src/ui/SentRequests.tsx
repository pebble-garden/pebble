import { useState } from 'react'
import { connections } from '../features/connections/client'
import { personName } from '../features/connections/person'
import type { ConnectionRequest } from '../../../shared/connections'
import { ActionButton, ErrorMessage, PersonPhoto } from './common'
import { toast } from './feedback'
import './sent-requests.css'

// A request sent again after a cancel is a new one with its own key, so it shows.
const requestKey = (request: ConnectionRequest) => `${request.person.id}/${request.requestedAt}`

// Pending requests you sent. Cancelling hides the row at once and restores it if the server refuses.
export function SentRequests({ sent, disabled, changed }: { sent: ConnectionRequest[]; disabled?: boolean; changed: () => void }) {
  const [hidden, setHidden] = useState<string[]>([])
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState('')
  const rows = sent.filter(request => !hidden.includes(requestKey(request)))
  async function cancel(request: ConnectionRequest) {
    setError('')
    setConfirming(null)
    setHidden(keys => [...keys, requestKey(request)])
    try {
      await connections.cancel(request.person.id)
      toast('Request cancelled')
    } catch (failure) {
      setHidden(keys => keys.filter(key => key !== requestKey(request)))
      setError(`Couldn’t cancel your request to ${personName(request.person)}. ${failure instanceof Error ? failure.message : 'Try again.'}`)
    }
    changed()
  }
  if (rows.length === 0 && !error) return null
  return <section className="requests-sent" aria-label="Sent requests">
    <h2 className="requests-sent-title">Sent <span className="request-count">{rows.length}</span></h2>
    <ErrorMessage>{error}</ErrorMessage>
    {rows.map(request => <div className="request-entry" key={request.person.id} role="group" aria-label={`Request to ${personName(request.person)}`}>
      <div className="request-profile">
        <PersonPhoto photoId={request.person.photoId} name={personName(request.person)} />
        <div className="request-copy"><h3>{personName(request.person)}</h3><p>{request.mode === 'dating' ? 'Dating interest sent' : 'Request sent'}</p></div>
      </div>
      <div className="request-actions">
        {confirming === requestKey(request)
          ? <>
            <ActionButton disabled={disabled} onClick={() => void cancel(request)}>Cancel request</ActionButton>
            <ActionButton secondary onClick={() => setConfirming(null)}>Keep</ActionButton>
          </>
          : <ActionButton secondary disabled={disabled} onClick={() => setConfirming(requestKey(request))}>Cancel</ActionButton>}
      </div>
    </div>)}
  </section>
}
