import { PhotoGalleryEditor, PhotoGalleryPanel } from './PhotoGallery';
import { AudienceSelect, GardenShowcasePicker, InterestOrderEditor, OwnProfilePreview, ProfileFinishCard, PromptsEditor } from './ProfileCustomization';
import { useProfileCustomization } from '../features/account/profile-customization-client';
import { haptic, toast } from './feedback';
import { ProfileCustomizationValueSchema, sameCustomization, type ProfileCustomizationValue } from '../../../shared/profile-customization';
import { usePhotoGallery } from '../features/account/usePhotoGallery';
import { legalPublication } from '../features/public/legal-content';
import { canShowDating, meetsMinimumAge } from './age-visibility'
import { PageSkeleton } from './loading/PageSkeleton'
import './parity-account.css'
import { MatchingSchedule } from './MatchingSchedule';
import { DatingPreferencesPanel } from './Preferences';
import { useContext, useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { Link, Navigate, UNSAFE_DataRouterContext, useBlocker, useNavigate, useSearchParams } from "react-router";
import {
  SaveAccountSchema,
  type Account,
} from "../../../shared/account";
import { AvailabilitySchema, type MatchingProfile } from "../../../shared/matchmaking";
import type { ProfileDetails } from "../../../shared/profile-details";
import { ProfileFactsSchema } from '../../../shared/profile-details';
import { globalInterestChoices } from "../features/account/global-interests";
import { customInterestLimit, interestAdditionProblem, interestCounts, interestLimit } from '../../../shared/interests';
import { useProfileDetails } from "../features/account/useProfileDetails";
import { ProfilePhotoError } from '../features/account/profile-photo-client';
import {
  photoChangedEvent,
  useProfilePhoto,
} from "../features/account/useProfilePhoto";
import { useAction } from "./hooks";
import {
  ActionButton,
  Avatar,
  Icon,
  ErrorMessage,
  ResourceState,
  Modal,
} from "./common";
import { useCurrent } from "./current";
import { ProfileSettings, ProfileSettingsLinks } from './Settings';
import { settingsCategories } from './settings-navigation';
import { LanguagePicker } from './LanguagePicker';

const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const suggestions = globalInterestChoices;
export function Interests({
  value,
  change,
  compact = false,
}: {
  value: string[];
  change: (value: string[]) => void;
  compact?: boolean;
}) {
  const [custom, setCustom] = useState("");
  return (
    <fieldset>
      <legend className={compact ? 'sr-only' : undefined}>Interests · choose at least one from the list or your own</legend>
      <div className="interest-chips">
        {[...new Set([...suggestions, ...value])].map((label) => (
          <button
            type="button"
            key={label}
            className={`chip ${value.includes(label) ? "selected" : ""}`}
             aria-pressed={value.includes(label)}
            disabled={!value.includes(label) && value.length >= interestLimit}
            onClick={() =>
              change(
                value.includes(label)
                  ? value.filter((item) => item !== label)
                  : value.length < interestLimit
                    ? [...value, label]
                    : value,
              )
            }
          >
            {label}
          </button>
        ))}
      </div>
      <div className="custom-interest-row">
        <label>
          {compact ? 'Add your own' : 'Custom interest'}
          <input
            maxLength={120}
            disabled={value.length >= interestLimit || interestCounts(value).custom >= customInterestLimit}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
        </label>
        <ActionButton
          secondary
          disabled={!!interestAdditionProblem(custom, value)}
          onClick={() => {
            if (!interestAdditionProblem(custom, value))
              change([...value, custom.trim()]);
            setCustom("");
          }}
        >
          Add
        </ActionButton>
      </div>
    </fieldset>
  );
}
export function Availability({
  value,
  change,
}: {
  value: MatchingProfile["availability"];
  change: (value: MatchingProfile["availability"]) => void;
}) {
  const errorId = useId();
  const errors = value.map((window, index) => {
    if (!AvailabilitySchema.safeParse(window).success) return 'Choose valid times, with the end after the start.';
    const overlap = value.findIndex((other, i) => i !== index && AvailabilitySchema.safeParse(other).success && window.dow === other.dow && window.start_time < other.end_time && other.start_time < window.end_time);
    return overlap === -1 ? '' : `This time overlaps window ${overlap + 1} on ${weekdays[window.dow]}.`;
  });
  return (
    <fieldset>
      <legend>Your usual week</legend>
      {value.map((window, index) => (
        <div className="availability-inputs" key={index}>
          <label>
            Day
            <select
              value={window.dow}
              onChange={(event) =>
                change(
                  value.map((item, i) =>
                    i === index ? { ...item, dow: +event.target.value } : item,
                  ),
                )
              }
            >
              {weekdays.map((name, dow) => (
                <option key={name} value={dow}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            From
            <input
              type="time"
              required
              aria-invalid={!!errors[index]}
              aria-describedby={errors[index] ? `${errorId}-${index}` : undefined}
              value={window.start_time.slice(0, 5)}
              onChange={(event) =>
                change(
                  value.map((item, i) =>
                    i === index
                      ? { ...item, start_time: event.target.value + ":00" }
                      : item,
                  ),
                )
              }
            />
          </label>
          <label>
            Until
            <input
              type="time"
              required
              aria-invalid={!!errors[index]}
              aria-describedby={errors[index] ? `${errorId}-${index}` : undefined}
              disabled={window.end_time === "24:00:00"}
              value={
                window.end_time === "24:00:00"
                  ? "00:00"
                  : window.end_time.slice(0, 5)
              }
              onChange={(event) =>
                change(
                  value.map((item, i) =>
                    i === index
                      ? { ...item, end_time: event.target.value + ":00" }
                      : item,
                  ),
                )
              }
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={window.end_time === "24:00:00"}
              onChange={(event) =>
                change(
                  value.map((item, i) =>
                    i === index
                      ? {
                          ...item,
                          end_time: event.target.checked
                            ? "24:00:00"
                            : "23:00:00",
                        }
                      : item,
                  ),
                )
              }
            />
            <span>Ends at midnight</span>
          </label>
          <ActionButton
            secondary
            onClick={() => change(value.filter((_, i) => i !== index))}
          >
            Remove
          </ActionButton>
          {errors[index] && <p className="error availability-error" role="alert" id={`${errorId}-${index}`}>{errors[index]}</p>}
        </div>
      ))}
      <ActionButton
        secondary
        disabled={value.length >= 56}
        onClick={() =>
          change([
            ...value,
            { dow: 1, start_time: "12:00:00", end_time: "17:00:00" },
          ])
        }
      >
        Add a time window
      </ActionButton>
    </fieldset>
  );
}
export type PhotoEditorHandle = { save: () => Promise<void> };
export function PhotoEditor({ onSavingChange, ref, busy = false }: { onSavingChange?: (saving: boolean) => void; ref?: Ref<PhotoEditorHandle>; busy?: boolean }) {
  const photo = useProfilePhoto();
  const current = useCurrent();
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [reconcile, setReconcile] = useState(false);
  const [selection, setSelection] = useState<{ file: File; preview: string } | null>(null);
  const [selectionError, setSelectionError] = useState('');
  const [galleryOpen, setGalleryOpen] = useState(false);
  const preview = selection?.preview;
  const pending = useRef(false);
  const disabled = busy || action.busy || photo.loading || !!photo.error || !photo.snapshot || reconcile;
  useImperativeHandle(ref, () => ({ save: saveSelection }));

  useEffect(() => {
    return () => { if (preview) URL.revokeObjectURL(preview); };
  }, [preview]);

  function choose(file: File) {
    action.clearError();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setSelectionError('Choose a JPEG, PNG or WebP image up to 5 MB.');
      return;
    }
    setSelectionError('');
    setSelection({ file, preview: URL.createObjectURL(file) });
  }

  async function saveSelection() {
    if (pending.current || reconcile) throw new Error('Reload the photo before retrying.');
    if (!photo.client || !photo.snapshot || photo.loading || photo.error) throw new Error('Reload your photo before continuing.');
    if (!selection) {
      if (!photo.snapshot.hasPhoto) throw new Error('Choose a profile photo to continue.');
      return;
    }
    const client = photo.client, revision = photo.snapshot.revision;
    pending.current = true;
    onSavingChange?.(true);
    try {
        setReconcile(true);
        await client.save(selection.file, revision, crypto.randomUUID());
        setSelection(null);
        setSelectionError('');
        window.dispatchEvent(new CustomEvent(photoChangedEvent, { detail: current.session.user.id }));
        if (!await photo.reload()) throw new Error('Photo saved. Reload its current state before continuing.');
        setReconcile(false);
    } finally {
      pending.current = false;
      onSavingChange?.(false);
    }
  }

  return <section className="account-panel matching-photo-panel" aria-label="Your photo">
    <div className="matching-photo-heading">
      <h3>Your photo</h3>
      <span>{selection ? 'Preview' : photo.snapshot?.hasPhoto ? 'Added' : 'Required'}</span>
    </div>
    <div className="matching-photo-row">
      <div className="matching-photo-portrait">
        {preview || photo.url ? <Avatar name={current.account?.profile?.display_name ?? ''} url={preview ?? photo.url} large/> :
          <svg viewBox="0 0 80 100" fill="none" aria-hidden="true">
            <circle cx="40" cy="34" r="16"/>
            <path d="M12 88V78c0-15 12-27 28-27s28 12 28 27v10"/>
          </svg>}
      </div>
      <div className="matching-photo-actions">
        <p className="matching-photo-title">{selection ? 'Looking like you?' : photo.snapshot?.hasPhoto ? 'Ready to meet people' : 'Put a face to your name'}</p>
        <p className="matching-photo-hint">{selection ? ref ? 'Your photo will be saved when you continue.' : 'Upload to add this photo to your profile.' : photo.snapshot?.hasPhoto ? 'Your photo is on your matching profile.' : 'Choose a clear photo of yourself.'}</p>
        {selection && !ref && <ActionButton disabled={disabled} onClick={() => void action.run(saveSelection)}>{action.busy ? 'Uploading…' : 'Upload photo'}</ActionButton>}
        <ActionButton secondary={!!selection || !!photo.snapshot?.hasPhoto} disabled={disabled} onClick={() => input.current?.click()}>
          {selection ? 'Choose another' : photo.snapshot?.hasPhoto ? 'Change photo' : 'Add photo'}
        </ActionButton>
      </div>
    </div>
    {!selection && !photo.snapshot?.hasPhoto && <p className="matching-photo-formats">JPG, PNG or WebP · Up to 5 MB</p>}
    {!selection && photo.snapshot?.hasPhoto && <div className="matching-photo-gallery-action">
      <ActionButton secondary disabled={disabled} onClick={() => setGalleryOpen(true)}>Manage photos</ActionButton>
    </div>}
    {galleryOpen && <PhotoGalleryEditor close={() => setGalleryOpen(false)}/>}
    <div hidden>
      <input ref={input} aria-label="Choose a photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) choose(file);
        }}/>
    </div>
    <ResourceState loading={photo.loading} error={photo.error} reload={photo.reload}/>
    <ErrorMessage>{selectionError || action.error}</ErrorMessage>
    {reconcile && <ActionButton secondary disabled={busy || action.busy || photo.loading} onClick={() => {
      void photo.reload().then(saved => { if (saved) setReconcile(false); });
    }}>Reload photo before retrying</ActionButton>}
  </section>;
}
export function Profile() {
  const current = useCurrent(),
    facts = useProfileDetails(
      current.session.user.id,
      current.session.access_token,
    );
  const photo = useProfilePhoto();
  const [search, setSearch] = useSearchParams();
  const draft = useRef<EditorDraft | null>(null);
  const [preview, setPreview] = useState<EditorDraft | null>(null);
  const [view, setView] = useState<"profile" | "preview">("profile");
  const adult = canShowDating(current.account?.profile?.birthdate);
  const requestedSection = search.get('section') === 'dating' && !adult ? 'basics' : search.get('section');
  const section = requestedSection === 'basics' || requestedSection === 'interests' || requestedSection === 'dating' ? requestedSection : null;
  function setSection(value: 'basics' | 'interests' | 'dating') {
    const next = new URLSearchParams(search);
    next.set('section', value);
    setSearch(next);
  }
  function closeEditor() {
    const next = new URLSearchParams(search);
    next.delete('section');
    setSearch(next, {replace:true});
    void facts.reload();
  }
  const profile = current.account?.profile;
  const settingsCategory = settingsCategories.find(category => category[0] === requestedSection);
  if (requestedSection === 'settings')
    return <div className="account-page settings-page"><div className="pagehead"><h2>Settings</h2></div><div className="settings-profile-summary"><Avatar name={profile?.display_name ?? ''} url={photo.url}/><div><b>{profile?.display_name}</b><p>{current.session.user.email}</p></div></div><ProfileSettingsLinks/><Link className="account-logout" to="/logout">Sign out of Pebble</Link></div>;
  if (settingsCategory)
    return <ProfileSettings key={settingsCategory[0]} section={settingsCategory[0]}/>;
  if (requestedSection === 'friends-preferences' || requestedSection === 'dating-preferences')
    return <Navigate replace to={`/matchmaking?mode=${requestedSection === 'dating-preferences' ? 'dating' : 'friends'}&preferences=true`}/>;
  return (
    <div className="account-page profile-page live-profile">
      <div className="pagehead">
        <h2>{section ? 'Edit profile' : 'Profile'}</h2>
        <div className="row">{section && <button type="button" className="btn light small" onClick={() => { if (draft.current) setPreview(draft.current); }}>Preview</button>}{!section && <Link className="round" aria-label="Settings" to="/profile?section=settings"><Icon name="Settings"/></Link>}</div>
      </div>
      {!section && <div className="profile-view-switch" role="group" aria-label="Profile view">
        <button type="button" aria-pressed={view === 'profile'} onClick={() => { if (view !== 'profile') haptic('light'); setView('profile'); }}>Your profile</button>
        <button type="button" aria-pressed={view === 'preview'} onClick={() => { if (view !== 'preview') haptic('light'); setView('preview'); }}>Preview</button>
      </div>}
      {!section && view === 'preview' ? <OwnProfilePreview ownerId={current.session.user.id} account={current.account!} details={facts.details ?? null} photoRevision={photo.snapshot?.revision} adult={adult}/>
      : !section ? <div className="profile-overview">
        <div className="profile-summary"><ProfileCompletion profile={profile} hasPhoto={!!photo.snapshot?.hasPhoto}><Avatar name={profile?.display_name ?? ''} url={photo.url} large/></ProfileCompletion><div><h3>{profile?.display_name}</h3><p>{profile?.location_city || 'Add your home area'}</p></div><button className="btn light small profile-edit-button" aria-label="Edit profile" onClick={() => setSection('basics')}><Icon name="Edit"/>Edit</button></div>
        {profile?.bio && <p className="profile-saved-bio">{profile.bio}</p>}
        <ProfileFinishCard profile={profile} hasPhoto={!!photo.snapshot?.hasPhoto} onAddPhoto={() => {
          const section = document.getElementById('profile-photos');
          section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          section?.querySelector<HTMLButtonElement>('.photo-gallery-toolbar .btn')?.click();
        }}/>
        <section id="profile-photos" className="profile-photos-section" aria-labelledby="profile-photos-title">
          <h3 id="profile-photos-title">Photos</h3>
          <PhotoGalleryPanel inline/>
        </section>
        <div className="account-group">
          <button className="account-row" onClick={() => setSection('basics')}><span className="account-row-icon"><Icon name="Profile"/></span><span className="account-row-copy"><b>About you</b><small>Photo, bio, prompts & personal details</small></span><Icon name="ChevronRight"/></button>
          <button className="account-row" onClick={() => setSection('interests')}><span className="account-row-icon"><Icon name="Events"/></span><span className="account-row-copy"><b>Interests & availability</b><small>{profile?.interests.length ?? 0} interests · {profile?.availability.length ?? 0} saved time windows</small></span><Icon name="ChevronRight"/></button>
          {adult && <button className="account-row" onClick={() => setSection('dating')}><span className="account-row-icon"><Icon name="Dating"/></span><span className="account-row-copy"><b>Dating details</b><small>Your identity & intentions</small></span><Icon name="ChevronRight"/></button>}
        </div>
        <p className="account-note">{adult ? 'Profile details are shared. Your Friends and Dating search preferences stay separate.' : 'Your profile and Friends search preferences stay separate.'}</p>
        <div className="account-group">
          <Link className="account-row" to="/matchmaking?mode=friends&preferences=true"><span className="account-row-icon"><Icon name="Friends"/></span><span className="account-row-copy"><b>Friends preferences</b><small>Who you’d like to meet & search area</small></span><Icon name="ChevronRight"/></Link>
          {adult && <Link className="account-row" to="/matchmaking?mode=dating&preferences=true"><span className="account-row-icon"><Icon name="Dating"/></span><span className="account-row-copy"><b>Dating preferences</b><small>Who you’d like to date & search area</small></span><Icon name="ChevronRight"/></Link>}
        </div>
      </div> : <>
        {(section === 'basics' || section === 'interests' || section === 'dating') && <div className="account-segments" role="group" aria-label="Profile sections">{(['basics', 'interests', 'dating'] as const).filter(tab => tab !== 'dating' || adult).map((tab, i) => <button key={tab} aria-pressed={section === tab} aria-label={['About You', 'Interests & Availability', 'Dating Profile'][i]} onClick={() => setSection(tab)}>{['About', 'Interests', 'Dating'][i]}</button>)}</div>}
        <div hidden={section !== 'basics' && section !== 'interests'}>
          <ResourceState loading={facts.loading && !facts.details} error={facts.error} reload={() => void facts.reload()} skeleton={<PageSkeleton view="profile" label="Loading profile details"/>}/>
          {facts.details && <ProfileDraft initial={current.account!} initialFacts={facts.details} factsResource={facts} section={section === 'interests' ? 'interests' : 'basics'} done={closeEditor} draftRef={draft}/>}
        </div>
        {adult && section === 'dating' && <section className="account-edit-fields"><DatingPreferencesPanel view="profile" done={closeEditor}/></section>}
      </>}
      {preview && <Modal className="account-preview-modal" title="Preview" close={() => setPreview(null)}>
        <OwnProfilePreview ownerId={current.session.user.id} account={{ ...current.account!, profile: preview.profile }} details={facts.details ? { ...facts.details, facts: preview.facts } : null}
          photoRevision={photo.snapshot?.revision} adult={adult} customization={preview.customization}/>
      </Modal>}
    </div>
  );
}

// A ring around the avatar shows how much of the profile is filled in.
function ProfileCompletion({ profile, hasPhoto, children }: { profile: Account['profile'] | undefined; hasPhoto: boolean; children: ReactNode }) {
  const steps = [hasPhoto, !!profile?.bio?.trim(), !!profile?.location_city?.trim(), !!profile?.interests.length, !!profile?.availability.length];
  const done = steps.filter(Boolean).length, percent = Math.round(done / steps.length * 100);
  return <div className={`profile-completion ${done === steps.length ? 'is-complete' : ''}`} style={{ '--completion': `${percent}%` } as CSSProperties}>
    {children}
    <span className="profile-completion-badge" aria-label={`Profile ${percent}% complete`}>{done === steps.length ? '✓' : `${done}/${steps.length}`}</span>
  </div>;
}

// The editor's current, possibly unsaved, choices.
type EditorDraft = { profile: MatchingProfile; facts: ProfileDetails['facts']; customization: ProfileCustomizationValue };

function DraftHistoryGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    if (historyAction !== 'POP') return false;
    if (nextLocation.pathname !== currentLocation.pathname) return true;
    return !['basics', 'dating', 'interests'].includes(new URLSearchParams(nextLocation.search).get('section') ?? '');
  });
  return blocker.state === 'blocked' ? <DiscardDraft keep={blocker.reset} discard={blocker.proceed}/> : null;
}

function DiscardDraft({ keep, discard }: { keep: () => void; discard: () => void }) {
  return <Modal variant="sheet" title="Discard changes?" close={keep}>
    <p>Your unsaved edits will be lost.</p>
    <div className="row wrap"><ActionButton secondary onClick={keep}>Keep editing</ActionButton><button type="button" className="btn" onClick={discard}>Discard</button></div>
  </Modal>;
}

function ProfileDraft({ initial, initialFacts, factsResource, section, done, draftRef }: {
  initial: Account;
  initialFacts: ProfileDetails;
  factsResource: ReturnType<typeof useProfileDetails>;
  section: 'basics' | 'interests';
  done: () => void;
  draftRef?: { current: EditorDraft | null };
}) {
  const current = useCurrent(), formId = useId(), navigate = useNavigate();
  const photo = useProfilePhoto(), photoInput = useRef<HTMLInputElement>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const { query: gallery } = usePhotoGallery(current.session.user.id, section === 'basics' && !!photo.snapshot?.hasPhoto);
  const hasGallery = (gallery.data?.count ?? 0) > 1;
  const [photoDraft, setPhotoDraft] = useState<{ file: File | null; revision: number; preview: string | null } | null>(null);
  const [photoReconcile, setPhotoReconcile] = useState(false);
  const saveLock = useRef(false);
  useEffect(() => {
    const url = photoDraft?.preview;
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [photoDraft]);
  const [source, setSource] = useState(initial.profile);
  const [profile, setProfile] = useState(() => structuredClone(initial.profile!));
  const [facts, setFacts] = useState(() => structuredClone(initialFacts.facts));
  const custom = useProfileCustomization();
  const [customDraft, setCustomDraft] = useState<ProfileCustomizationValue | null>(null);
  const customValue = customDraft ?? custom.value;
  const customChanged = !!customDraft && !sameCustomization(customDraft, custom.value);
  const [invalidPrompt, setInvalidPrompt] = useState<string | null>(null);
  const changeCustom = (value: Partial<ProfileCustomizationValue>) => { setInvalidPrompt(null); setCustomDraft({ ...customValue, ...value }); };
  const adultDraft = canShowDating(current.account?.profile?.birthdate);
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const dirty = customChanged || !!photoDraft || JSON.stringify(profile) !== JSON.stringify(source) || JSON.stringify(facts) !== JSON.stringify(initialFacts.facts);
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  useEffect(() => { if (draftRef) draftRef.current = { profile, facts, customization: customValue }; });
  // Unsaved edits ask before they are thrown away: Cancel, links elsewhere in the app, and closing the tab.
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || link.target || link.origin !== window.location.origin || link.closest('dialog')) return;
      const to = link.pathname + link.search + link.hash;
      if (link.pathname + link.search === window.location.pathname + window.location.search) return;
      event.preventDefault(); event.stopPropagation();
      setLeaving({ go: () => navigate(to) });
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => { window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('click', click, true); };
  }, [dirty, navigate]);
  if (source !== initial.profile) {
    setSource(initial.profile);
    setProfile(structuredClone(initial.profile!));
    setError('');
  }
  const update = (value: Partial<MatchingProfile>) => setProfile(before => ({ ...before, ...value }));
  const busy = saving || current.busy || factsResource.busy;
  function stagePhoto(file: File | null) {
    if (busy || photo.loading || photo.error || !photo.snapshot || photoReconcile) return;
    if (file && (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024 || file.size === 0)) {
      setError('Choose a JPEG, PNG or WebP image up to 5 MB.');
      return;
    }
    setError('');
    setPhotoDraft({ file, revision: photo.snapshot.revision, preview: file ? URL.createObjectURL(file) : null });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || saveLock.current) return;
    setError('');
    if (photoReconcile || photoDraft && (!photo.client || photo.loading || photo.error || !photo.snapshot || photoDraft.revision !== photo.snapshot.revision)) {
      setPhotoReconcile(true);
      setError('Reload the saved photo before saving again. Other profile drafts are still here.');
      return;
    }
    const parsed = SaveAccountSchema.safeParse({ ...current.account!, profile });
    const optional = ProfileFactsSchema.safeParse(facts);
    if (!parsed.success || !optional.success) {
      setError(!parsed.success ? parsed.error.issues[0].message : !optional.success ? optional.error.issues[0].message : 'Check your profile.');
      return;
    }
    if (profile.birthdate && !meetsMinimumAge(profile.birthdate)) {
      setError("You must be at least 18 to use Pebble.");
      return;
    }
    let nextCustomization;
    if (customChanged && customDraft) {
      const prompts = (customDraft.prompts ?? []).map(item => ({ ...item, answer: item.answer.trim() }));
      const empty = prompts.find(item => !item.answer);
      if (empty) {
        setError('Answer each prompt or remove it.');
        setInvalidPrompt(empty.id);
        requestAnimationFrame(() => {
          const field = document.getElementById(`prompt-${empty.id}`);
          field?.scrollIntoView?.({ block: 'center' });
          field?.focus({ preventScroll: true });
        });
        return;
      }
      const result = ProfileCustomizationValueSchema.safeParse({
        ...customDraft,
        interestOrder: customDraft.interestOrder.filter(label => profile.interests.includes(label)),
        prompts,
        datingBio: customDraft.datingBio?.trim() || null,
      });
      if (!result.success) {
        setError(result.error.issues[0].message);
        return;
      }
      nextCustomization = result.data;
    }
    const factsChanged = JSON.stringify(optional.data) !== JSON.stringify(initialFacts.facts);
    if (factsChanged && !factsResource.canWrite) {
      setError('Reload optional details before saving again. Your draft is still here.');
      return;
    }
    saveLock.current = true;
    setSaving(true);
    let wrote = false;
    let photoAttempted = false;
    try {
      if (JSON.stringify(profile) !== JSON.stringify(current.account?.profile)) { if (!await current.save(parsed.data)) return; wrote = true; }
      if (factsChanged) wrote = true;
      if (factsChanged && !await factsResource.save({ expectedRevision: initialFacts.revision, facts: optional.data })) {
        setError('Your main profile is saved, but optional details could not be confirmed. The photo has not been changed. Reload optional details before trying again.');
        return;
      }
      if (nextCustomization) {
        try {
          wrote = true;
          await custom.save(nextCustomization);
          setCustomDraft(null);
        } catch {
          setError('Your profile is saved, but your prompts and display choices were not. Try saving again.');
          return;
        }
      }
      if (photoDraft) {
        setPhotoReconcile(true);
        photoAttempted = true;
        await photo.client!.save(photoDraft.file, photoDraft.revision, crypto.randomUUID());
        setPhotoDraft(null);
        window.dispatchEvent(new CustomEvent(photoChangedEvent, { detail: current.session.user.id }));
        if (!await photo.reload()) {
          setError('Profile details and photo are saved, but the photo preview could not be refreshed. Reload the saved photo before continuing.');
          return;
        }
        setPhotoReconcile(false);
      }
      haptic('success');
      toast('Profile saved');
      done();
    } catch (failure) {
      // A clear rejection (not a photo we can use, or the change limit) changed nothing, so there is nothing to reload.
      if (photoAttempted && failure instanceof ProfilePhotoError && (failure.status === 400 || failure.status === 429)) {
        setPhotoDraft(null);
        setPhotoReconcile(false);
        setError(`${wrote ? 'Profile details are saved. ' : ''}${failure.message}`);
        return;
      }
      setError(photoAttempted
        ? `${wrote ? 'Profile details are saved. ' : ''}The photo change could not be confirmed and may already be saved. Reload the saved photo before retrying. ${failure instanceof Error ? failure.message : ''}`
        : 'Profile details could not be confirmed. Reload account and optional details before retrying. The photo has not been changed.');
    } finally { saveLock.current = false; setSaving(false); }
  }
  return <div className="profile-editor">
    <div className="account-edit-fields">
      {section === 'basics' && <section className="profile-photo-editor">
        <div className="profile-edit-photo">
          <Avatar name={profile.display_name} url={photoDraft ? photoDraft.preview : photo.url} large/>
          <div className="profile-edit-photo-actions">
            <ActionButton secondary disabled={busy || !!photoDraft || photoReconcile} onClick={() => setGalleryOpen(true)}>Manage photos</ActionButton>
            {!hasGallery && <ActionButton secondary disabled={busy || photo.loading || !!photo.error || !photo.snapshot || photoReconcile} onClick={() => photoInput.current?.click()}>
              {(photoDraft ? !!photoDraft.file : photo.snapshot?.hasPhoto) ? 'Change photo' : 'Add photo'}
            </ActionButton>}
            {!hasGallery && (photoDraft ? !!photoDraft.file : photo.snapshot?.hasPhoto) &&
              <button className="account-edit-text is-danger" aria-label="Remove photo" type="button" disabled={busy || photo.loading || !!photo.error || photoReconcile} onClick={() => stagePhoto(null)}>Remove</button>}
          </div>
        </div>
        {galleryOpen && <PhotoGalleryEditor close={() => setGalleryOpen(false)}/>}
        <ResourceState loading={photo.loading} error={photo.error} reload={() => { void photo.reload(); }}/>
        <label hidden>Choose a photo<input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || photo.loading || !!photo.error || !photo.snapshot || photoReconcile} onChange={event => { const file = event.target.files?.[0]; if (file) stagePhoto(file); event.target.value = ''; }}/></label>
      </section>}
      {photoDraft && <p className="account-note">Photo {photoDraft.file ? 'selection' : 'removal'} will be saved with Save changes.</p>}
      {photoReconcile && <ActionButton secondary disabled={busy || photo.loading} onClick={() => { void photo.reload().then(saved => { if (saved) { setPhotoDraft(null); setPhotoReconcile(false); setError('Saved photo reloaded. Any unsaved photo selection was discarded.'); } }); }}>Reload saved photo and discard photo draft</ActionButton>}
      <form id={formId} className="profile-draft" onSubmit={event => void save(event)}>
        <fieldset disabled={busy || !current.available}>
          <div hidden={section !== 'basics'}>
            <label>Display name<input required maxLength={120} autoComplete="nickname" value={profile.display_name} onChange={event => update({ display_name: event.target.value })}/></label>
            <label>Bio <span className="profile-bio-count">{profile.bio?.length ?? 0}/1000</span><textarea maxLength={1000} rows={3} value={profile.bio ?? ''} onChange={event => update({ bio: event.target.value || null })}/></label>
            {adultDraft && <>
              <label className="account-check"><input type="checkbox" checked={customValue.datingBio !== null && customValue.datingBio !== undefined} disabled={!custom.query.data}
                onChange={event => changeCustom({ datingBio: event.target.checked ? '' : null })}/>Use a different bio in Dating</label>
              {customValue.datingBio !== null && customValue.datingBio !== undefined &&
                <label>Dating bio <span className="profile-bio-count">{customValue.datingBio.length}/1000</span>
                  <textarea maxLength={1000} rows={3} placeholder="Leave empty to use your bio" value={customValue.datingBio} disabled={!custom.query.data}
                    onChange={event => changeCustom({ datingBio: event.target.value })}/></label>}
            </>}
            <div className="profile-birthday" role="group" aria-label="Birthday">
              <div className="profile-birthday-row">
                <div>
                  <strong>Birthday</strong>
                  {profile.birthdate
                    ? <time dateTime={profile.birthdate}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(profile.birthdate + 'T00:00:00Z'))}</time>
                    : <span>Not on file</span>}
                </div>
                <span className="profile-birthday-private">Private</span>
              </div>
              <p className="account-note">Only your age is shown. <a href={`mailto:${legalPublication.contactEmail}`}>Contact support</a> for corrections.</p>
            </div>
            <label>Hometown<input aria-describedby="profile-hometown-note" maxLength={120} value={profile.location_city ?? ''} onChange={event => update({ location_city: event.target.value || null })}/></label>
            <p id="profile-hometown-note" className="account-note">Search area is separate.</p>
            <fieldset disabled={!factsResource.canWrite}>
              {(['education', 'occupation'] as const).map(key => <div key={key}>
                <label>{key === 'education' ? 'Education' : 'Occupation'} (optional)<input maxLength={120} value={facts[key]} onChange={event => setFacts({ ...facts, [key]: event.target.value })}/></label>
                <label className="account-check"><input type="checkbox" checked={facts.visibility[key]} onChange={event => setFacts({ ...facts, visibility: { ...facts.visibility, [key]: event.target.checked } })}/>Show {key}</label>
                {adultDraft && facts.visibility[key] && <AudienceSelect field={key} value={customValue.audiences[key]} disabled={!custom.query.data} change={value => changeCustom({ audiences: { ...customValue.audiences, [key]: value } })}/>}
              </div>)}
              <LanguagePicker value={facts.languages} change={languages => setFacts({ ...facts, languages })}/>
              <label className="account-check"><input type="checkbox" checked={facts.visibility.languages} onChange={event => setFacts({ ...facts, visibility: { ...facts.visibility, languages: event.target.checked } })}/>Show languages</label>
              {adultDraft && facts.visibility.languages && <AudienceSelect field="languages" value={customValue.audiences.languages} disabled={!custom.query.data} change={value => changeCustom({ audiences: { ...customValue.audiences, languages: value } })}/>}
            </fieldset>
            <PromptsEditor prompts={customValue.prompts ?? []} adult={adultDraft} disabled={!custom.query.data} invalid={invalidPrompt} change={prompts => changeCustom({ prompts })}/>
            <GardenShowcasePicker value={customValue.gardenItem} disabled={!custom.query.data} change={gardenItem => changeCustom({ gardenItem })}/>
            <details className="profile-account-details"><summary>Account username</summary><label>Username<input required maxLength={80} value={profile.username} onChange={event => update({ username: event.target.value })}/></label></details>
          </div>
          <div hidden={section !== 'interests'}>
            <h3 className="account-section-label">Interests <span>{profile.interests.length}/{interestLimit}</span></h3>
            <Interests compact value={profile.interests} change={interests => update({ interests })}/>
            <InterestOrderEditor interests={profile.interests} order={customValue.interestOrder} disabled={!custom.query.data} change={interestOrder => changeCustom({ interestOrder })}/>
            <div className="account-divider"/>
            <h3 className="account-section-label">Weekly availability</h3>
            <p className="account-note">{profile.availability.length ? `${profile.availability.length} saved time ${profile.availability.length === 1 ? 'window' : 'windows'}` : 'Add times that usually work for you.'}</p>
            <div className="profile-availability"><Availability value={profile.availability} change={availability => update({ availability })}/></div>
          </div>
        </fieldset>
      </form>
      {section === 'interests' && <MatchingSchedule compact token={current.session.access_token} disabled={busy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>}
      {current.error && <ActionButton secondary onClick={current.reload}>Reload account and replace draft before saving again</ActionButton>}
      {!factsResource.canWrite && <ActionButton secondary disabled={busy} onClick={() => { void factsResource.reload().then(saved => { if (saved) { setFacts(structuredClone(saved.facts)); setError(''); } }); }}>Reload saved optional details to replace this draft</ActionButton>}
    </div>
    <div className={`profile-save-bar ${dirty ? 'is-dirty' : ''}`}><ErrorMessage>{error || current.error || factsResource.error}</ErrorMessage>{dirty && <span className="profile-save-status" role="status">Unsaved changes</span>}<button className="btn light" type="button" disabled={busy} onClick={() => dirty ? setLeaving({ go: done }) : done()}>Cancel</button><button className="btn" form={formId} disabled={busy || !current.available}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    {dirty && dataRouter && <DraftHistoryGuard/>}
    {leaving && <DiscardDraft keep={() => setLeaving(null)} discard={leaving.go}/>}
  </div>;
}
