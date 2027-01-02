import { useRef, useState } from 'react'
import { SaveProfileSchema } from '../../../../shared/profile'
import { editableProfile } from './account-client'
import { interestSelectionProblem } from '../../../../shared/interests'
import { ActionButton, ErrorMessage, Modal } from '@pebble/ui'
import { useCurrent } from '../../auth/current'
import { useAction } from '../../data/request-hooks'
import { Interests } from './Profile'
import { MatchingSchedule } from '../matchmaking/MatchingSchedule'
import { FreeTimes } from '../matchmaking/FreeTimes'

// Edit canonical profile fields without leaving the matching task that opened them.
export function SharedProfileEditor({ field, close }: { field: 'interests' | 'availability'; close: () => void }) {
  const current = useCurrent()
  const action = useAction()
  const initial = current.account.profile!
  const [interests, setInterests] = useState(initial.interests)
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const locked = useRef(false)
  const busy = action.busy || current.busy || scheduleBusy
  return <Modal title={field === 'interests' ? 'Your interests' : 'Your availability'} close={() => { if (!busy && !locked.current) close() }}>
    <form className="account-form" onSubmit={event => {
      event.preventDefault()
      if (busy || locked.current || !current.available) return
      if (field === 'availability') { close(); return }
      locked.current = true
      void action.run(async () => {
        const error = interestSelectionProblem(interests)
        if (error) throw new Error(error)
        const parsed = SaveProfileSchema.safeParse({ ...editableProfile(current.account.profile!), interests })
        if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check your choices before saving.')
        if (await current.saveProfile(parsed.data)) {
          window.dispatchEvent(new Event('pebble:matching-changed'))
          close()
        }
      }).finally(() => { locked.current = false })
    }}>
      {field === 'interests' && <fieldset disabled={busy || !current.available}><Interests value={interests} change={setInterests}/></fieldset>}
      {field === 'availability' && <>
        <p className="account-note">Timezone and sharing changes save immediately. Save free times applies your weekly times.</p>
        <MatchingSchedule compact disabled={action.busy || current.busy}
          onBusyChange={setScheduleBusy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>
        <FreeTimes disabled={action.busy || current.busy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>
      </>}
      <ErrorMessage>{action.error || current.error}</ErrorMessage>
      {current.error && <ActionButton secondary disabled={busy} onClick={current.reload}>Reload profile</ActionButton>}
      <div className="row">
        <ActionButton secondary disabled={busy} onClick={close}>Cancel</ActionButton>
        <button className="btn" disabled={busy || !current.available}>{busy ? 'Saving…' : field === 'availability' ? 'Done' : 'Save changes'}</button>
      </div>
    </form>
  </Modal>
}
