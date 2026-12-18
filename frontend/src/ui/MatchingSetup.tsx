import { useRef, useState, type FormEvent } from 'react'
import { interestSelectionProblem } from '../../../shared/interests'
import { ApiRequestError } from '../auth/authorizedRequest'
import { datingClient } from '../features/matchmaking/dating-client'
import { friendsClient } from '../features/matchmaking/friends-client'
import { useGallery } from '../features/account/photos-client'
import { editableProfile } from '../features/account/account-client'
import { ActionButton, ErrorMessage, Modal, ResourceState } from './common'
import { useCurrent } from './current'
import { useAction, useLoad } from './hooks'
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
  const status = useMatchingSetupStatus(mode)
  return <div className="matching-setup">
    <ResourceState loading={status.loading} error={status.error} reload={status.reload}/>
    {status.value && <MatchingSetupSteps mode={mode} profileReady={status.value.profileReady} done={done} onBusyChange={onBusyChange}/>}
  </div>
}

function MatchingSetupSteps({ mode, profileReady, done, onBusyChange }: {
  mode: Mode; profileReady: boolean; done: () => void; onBusyChange: (busy: boolean) => void
}) {
  const [profileSaved, setProfileSaved] = useState(profileReady)

  const steps = mode === 'dating' ? ['Profile', 'Preferences'] : ['Profile', 'Area']
  const step = profileSaved ? 1 : 0
  const progress = <SetupProgress steps={steps} step={step}/>
  if (!profileSaved) return <>{progress}<div className="setup-step" key="profile"><SharedProfileStep onBusyChange={onBusyChange} done={() => setProfileSaved(true)}/></div></>

  async function finishFriends() {
    // Starting is idempotent. Read where setup stands first on every attempt.
    const before = await friendsClient.status()
    if (before.eligible) return ''
    if (before.reason === 'discovery_off') return 'Turn on Friends discovery in your privacy settings first.'
    if (before.reason === 'location') return 'Your saved search area has expired. Choose your area again, then tap “Save and start Friends”.'
    try {
      return (await friendsClient.start()).eligible ? '' : 'Friends setup could not be confirmed.'
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.code === 'friends_setup_required') return 'Friends setup could not be confirmed.'
      throw failure
    }
  }

  async function finishDating() {
    const saved = await datingClient.status()
    const blocker = saved.reason
    if (blocker === 'profile' || blocker === 'location' || blocker === 'preferences') {
      return 'Review your Dating details and search area.'
    }
    if (blocker === 'discovery_off') return 'Turn on Dating discovery in your privacy settings first.'
    if (blocker && blocker !== 'paused') return 'Dating setup could not be confirmed. Check your photo, interests, and search area.'
    if (!saved.enabled) await datingClient.setEnabled({ enabled: true, expectedRevision: saved.revision })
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

const datingStatus = (signal: AbortSignal) => datingClient.status(signal)

function DatingSetupPreferences({ done, finishSetup, onBusyChange }: { done: () => void; finishSetup: () => Promise<string>; onBusyChange: (busy: boolean) => void }) {
  const runtime = useLoad(datingStatus)
  return <>
    <ResourceState loading={runtime.loading} error={runtime.error} reload={runtime.reload}/>
    {runtime.value?.enabled ? <>
      {runtime.value.areaReady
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
