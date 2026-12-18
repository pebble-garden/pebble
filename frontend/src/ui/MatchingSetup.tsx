import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react'
import { interestSelectionProblem } from '../../../shared/interests'
import type { MatchingSetupStatus } from '../../../shared/friends-discovery'
import { datingDiscoveryBlocker } from '../../../shared/dating-live'
import { datingLiveClient } from '../features/matchmaking/dating-live-client'
import { useGallery } from '../features/account/photos-client'
import { editableProfile } from '../features/account/account-client'
import { ActionButton, ErrorMessage, Modal, ResourceState } from './common'
import { useCurrent } from './current'
import { useAction, useLoad } from './hooks'
import { matchingClient } from './matching-client'
import { useMatchingSetupStatus } from './useMatchingSetupStatus'
import { DatingPreferencesPanel, FriendsPreferencesPanel } from './Preferences'
import { Interests, PhotoEditor, type PhotoEditorHandle } from './Profile'
import './matching-setup.css'

type Mode = 'friends' | 'dating'
const names = { friends: 'Friends matchmaking', dating: 'Dating' }

export function MatchingSetup({ mode, close, done }: { mode: Mode; close: () => void; done: () => void }) {
  const [busy, setBusy] = useState(false)
  return <Modal className="matching-setup-modal" title={`Set up ${names[mode]}`} close={() => { if (!busy) close() }}>
    <MatchingSetupContent mode={mode} done={done} onBusyChange={setBusy}/>
  </Modal>
}

function MatchingSetupContent({ mode, done, onBusyChange }: {
  mode: Mode; done: () => void; onBusyChange: (busy: boolean) => void
}) {
  const status = useMatchingSetupStatus()
  return <div className="matching-setup">
    <ResourceState loading={status.loading} error={status.error} reload={status.reload}/>
    {status.value && <MatchingSetupSteps mode={mode} status={status.value} done={done} onBusyChange={onBusyChange}/>}
  </div>
}

function MatchingSetupSteps({ mode, status, done, onBusyChange }: {
  mode: Mode; status: MatchingSetupStatus; done: () => void; onBusyChange: (busy: boolean) => void
}) {
  const [profileSaved, setProfileSaved] = useState(status.profileReady)
  const current = useCurrent()
  const token = current.session.access_token
  const client = useMemo(() => matchingClient(token), [token])

  const steps = mode === 'dating' ? ['Profile', 'Preferences'] : ['Profile', 'Area']
  const step = profileSaved ? 1 : 0
  const progress = <SetupProgress steps={steps} step={step}/>
  if (!profileSaved) return <>{progress}<div className="setup-step" key="profile"><SharedProfileStep onBusyChange={onBusyChange} done={() => setProfileSaved(true)}/></div></>

  async function finishFriends() {
    // The POST is idempotent. Confirm the owner state first on every attempt.
    const before = await client.friendsStatus()
    if (!before.eligible && before.reason === 'discovery_off') return 'Turn on Friends discovery in your privacy settings first.'
    if (!before.eligible && before.reason === 'location') return 'Your saved search area has expired. Choose your area again, then tap “Save and start Friends”.'
    if (!before.eligible) await client.startFriends()
    return (await client.friendsStatus()).eligible ? '' : 'Friends setup could not be confirmed.'
  }

  async function finishDating() {
    const dating = datingLiveClient(token)
    const saved = await dating.status()
    const blocker = datingDiscoveryBlocker(saved)
    if (blocker === 'profile' || blocker === 'location' || blocker === 'preferences') {
      return 'Review your Dating details and search area.'
    }
    if (blocker === 'discovery_off') return 'Turn on Dating discovery in your privacy settings first.'
    if (blocker && blocker !== 'paused') return 'Dating setup could not be confirmed. Check your photo, interests, and search area.'
    if (!saved.aggregate.profile.enabled) {
      await dating.enable({ enabled: true, expectedProfileRevision: saved.aggregate.profileRevision, expectedSearchRevision: saved.aggregate.searchRevision })
    }
    return ''
  }

  if (mode === 'dating') return <>
    {progress}
    <div className="setup-step" key="preferences">
    <DatingSetupPreferences done={done} finishSetup={finishDating} onBusyChange={onBusyChange}/>
    </div>
  </>

  return <>
    {progress}
    <div className="setup-step" key="area">
    <h3>Choose your search area</h3>
    <p>When you save, your profile can appear in Friends. You can pause in your discovery settings.</p>
    <FriendsPreferencesPanel done={done} onSavingChange={onBusyChange} finishSetup={finishFriends} submitLabel="Save and start Friends"/>
    </div>
  </>
}

function SetupProgress({ steps, step }: { steps: string[]; step: number }) {
  return <div className="setup-progress">
    <p className="setup-progress-label">Step {step + 1} of {steps.length} · {steps[step]}</p>
    <ol aria-hidden="true">{steps.map((name, index) => <li key={name} className={index < step ? 'done' : index === step ? 'current' : ''}/>)}</ol>
  </div>
}

function DatingSetupPreferences({ done, finishSetup, onBusyChange }: { done: () => void; finishSetup: () => Promise<string>; onBusyChange: (busy: boolean) => void }) {
  const token = useCurrent().session.access_token
  const runtime = useLoad(useCallback(signal => datingLiveClient(token).status(signal), [token]))
  return <>
    <ResourceState loading={runtime.loading} error={runtime.error} reload={runtime.reload}/>
    {runtime.value?.aggregate.profile.enabled ? <>
      {runtime.value.aggregate.eligibility.locationResolved
        ? <ActionButton onClick={done}>Continue</ActionButton>
        : <p>Pause Dating from Discover to confirm your search area again.</p>}
    </> : runtime.value && <DatingPreferencesPanel view="setup" done={done} onSavingChange={onBusyChange} finishSetup={finishSetup}/>}
  </>
}

function SharedProfileStep({ done, onBusyChange }: { done: () => void; onBusyChange: (busy: boolean) => void }) {
  const current = useCurrent()
  const gallery = useGallery(true)
  const action = useAction()
  const profile = current.account.profile!
  const [interests, setInterests] = useState(profile.interests)
  const photoEditor = useRef<PhotoEditorHandle>(null)
  const saving = useRef(false)
  const busy = action.busy || current.busy || current.loading

  function submit(event: FormEvent) {
    event.preventDefault()
    if (saving.current || busy) return
    saving.current = true
    onBusyChange(true)
    void action.run(async () => {
      const problem = interestSelectionProblem(interests)
      if (problem) throw new Error(problem)
      if (!photoEditor.current) throw new Error('Your photo is still loading. Try again.')
      await photoEditor.current.save()
      if (JSON.stringify(interests) !== JSON.stringify(profile.interests) &&
          !await current.saveProfile({ ...editableProfile(profile), interests })) return
      done()
    }).finally(() => { saving.current = false; onBusyChange(false) })
  }

  return <>
    <h3>Your matching profile</h3>
    <p>Your photo and interests carry across matching features.</p>
    <PhotoEditor ref={photoEditor} busy={busy}/>
    <form className="account-form" onSubmit={submit}>
      <fieldset disabled={busy}><Interests value={interests} change={setInterests}/></fieldset>
      <ErrorMessage>{action.error || current.error}</ErrorMessage>
      {current.error && <ActionButton secondary disabled={busy} onClick={current.reload}>Reload profile</ActionButton>}
      <button className="btn" disabled={busy || gallery.isPending || !current.available}>Save and continue</button>
    </form>
  </>
}
