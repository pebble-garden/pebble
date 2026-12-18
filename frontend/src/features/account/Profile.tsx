import { PhotoGalleryEditor, PhotoGalleryPanel } from './PhotoGallery';
import { AudienceSelect, GardenShowcasePicker, InterestOrderEditor, OwnProfilePreview, ProfileFinishCard, PromptsEditor } from './ProfileCustomization';
import { useProfileCustomization, useProfileDetails } from './profile-client';
import { haptic, toast } from '../../ui/feedback';
import { ProfileCustomizationValueSchema, sameCustomization, type ProfileCustomizationValue } from '../../../../shared/profile-customization';
import { legalPublication } from '../public/legal-content';
import { canShowDating } from './age-visibility'
import { PageSkeleton } from '../../ui/loading/PageSkeleton'
import '../../ui/parity-account.css'
import { MatchingSchedule } from '../matchmaking/MatchingSchedule';
import { FreeTimes } from '../matchmaking/FreeTimes';
import { DatingPreferencesPanel } from '../matchmaking/Preferences';
import { useContext, useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { Link, Navigate, UNSAFE_DataRouterContext, useBlocker, useNavigate, useSearchParams } from "react-router";
import { photoUploadBytes, photoUploadTypes } from "../../../../shared/photos";
import { SaveProfileSchema, type Profile as SavedProfile, type SaveProfile } from "../../../../shared/profile";
import type { ProfileDetails } from "../../../../shared/profile-details";
import { ProfileFactsSchema } from '../../../../shared/profile-details';
import { globalInterestChoices } from "./global-interests";
import { customInterestLimit, interestAdditionProblem, interestCounts, interestLimit } from '../../../../shared/interests';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '../../auth/authorizedRequest';
import { editableProfile } from './account-client';
import { galleryKey, photosClient, useGallery, usePhotoUrl } from './photos-client';
import { useAction } from "../../ui/hooks";
import {
  ActionButton,
  Avatar,
  Icon,
  ErrorMessage,
  ResourceState,
  Modal,
} from "../../ui/common";
import { useCurrent } from "../../auth/current";
import { ProfileSettings, ProfileSettingsLinks } from './Settings';
import { settingsCategories } from './settings-navigation';
import { LanguagePicker } from './LanguagePicker';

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
const acceptedPhoto = (file: File) => (photoUploadTypes as readonly string[]).includes(file.type) && file.size > 0 && file.size <= photoUploadBytes;

// The signed-in user's profile photo: the first of their gallery.
function useProfilePhoto() {
  const gallery = useGallery();
  const primary = gallery.data?.photos[0] ?? null;
  const photo = usePhotoUrl(primary?.id);
  const reload = async () => (await gallery.refetch()).isSuccess;
  return {
    gallery: gallery.data ?? null,
    hasPhoto: !!primary,
    url: photo.url,
    loading: gallery.isPending || photo.loading,
    error: gallery.isError ? 'Your photo couldn’t be loaded.' : '',
    reload,
  };
}

// Puts `file` in the place of the profile photo (or first, when there is none), or removes the
// profile photo when `file` is null. The gallery revision it was chosen against must still hold.
function useProfilePhotoWriter() {
  const cache = useQueryClient(), owner = useCurrent().session.user.id;
  return async (file: File | null, revision: number, primaryId: string | null) => {
    const requestId = crypto.randomUUID();
    const next = file
      ? await photosClient.add(file, revision, requestId, primaryId ?? undefined)
      : await photosClient.change({ action: 'remove', expectedRevision: revision, requestId, photoId: primaryId! });
    cache.setQueryData(galleryKey(owner), next);
  };
}

export type PhotoEditorHandle = { save: () => Promise<void> };
export function PhotoEditor({ onSavingChange, ref, busy = false }: { onSavingChange?: (saving: boolean) => void; ref?: Ref<PhotoEditorHandle>; busy?: boolean }) {
  const photo = useProfilePhoto();
  const write = useProfilePhotoWriter();
  const current = useCurrent();
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [reconcile, setReconcile] = useState(false);
  const [selection, setSelection] = useState<{ file: File; preview: string } | null>(null);
  const [selectionError, setSelectionError] = useState('');
  const [galleryOpen, setGalleryOpen] = useState(false);
  const preview = selection?.preview;
  const pending = useRef(false);
  const disabled = busy || action.busy || photo.loading || !!photo.error || !photo.gallery || reconcile;
  useImperativeHandle(ref, () => ({ save: saveSelection }));

  useEffect(() => {
    return () => { if (preview) URL.revokeObjectURL(preview); };
  }, [preview]);

  function choose(file: File) {
    action.clearError();
    if (!acceptedPhoto(file)) {
      setSelectionError('Choose a JPEG, PNG or WebP image up to 5 MB.');
      return;
    }
    setSelectionError('');
    setSelection({ file, preview: URL.createObjectURL(file) });
  }

  async function saveSelection() {
    if (pending.current || reconcile) throw new Error('Reload the photo before retrying.');
    if (!photo.gallery || photo.error) throw new Error('Reload your photo before continuing.');
    if (!selection) {
      if (!photo.hasPhoto) throw new Error('Choose a profile photo to continue.');
      return;
    }
    const gallery = photo.gallery;
    pending.current = true;
    onSavingChange?.(true);
    try {
        await write(selection.file, gallery.revision, gallery.photos[0]?.id ?? null);
        setSelection(null);
        setSelectionError('');
    } catch (failure) {
        // A refused photo changed nothing. Anything else may have been saved.
        if (!(failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && failure.code !== 'revision_conflict')) setReconcile(true);
        throw failure;
    } finally {
      pending.current = false;
      onSavingChange?.(false);
    }
  }

  return <section className="account-panel matching-photo-panel" aria-label="Your photo">
    <div className="matching-photo-heading">
      <h3>Your photo</h3>
      <span>{selection ? 'Preview' : photo.hasPhoto ? 'Added' : 'Required'}</span>
    </div>
    <div className="matching-photo-row">
      <div className="matching-photo-portrait">
        {preview || photo.url ? <Avatar name={current.account.profile?.displayName ?? ''} url={preview ?? photo.url} large/> :
          <svg viewBox="0 0 80 100" fill="none" aria-hidden="true">
            <circle cx="40" cy="34" r="16"/>
            <path d="M12 88V78c0-15 12-27 28-27s28 12 28 27v10"/>
          </svg>}
      </div>
      <div className="matching-photo-actions">
        <p className="matching-photo-title">{selection ? 'Looking like you?' : photo.hasPhoto ? 'Ready to meet people' : 'Put a face to your name'}</p>
        <p className="matching-photo-hint">{selection ? ref ? 'Your photo will be saved when you continue.' : 'Upload to add this photo to your profile.' : photo.hasPhoto ? 'Your photo is on your matching profile.' : 'Choose a clear photo of yourself.'}</p>
        {selection && !ref && <ActionButton disabled={disabled} onClick={() => void action.run(saveSelection)}>{action.busy ? 'Uploading…' : 'Upload photo'}</ActionButton>}
        <ActionButton secondary={!!selection || photo.hasPhoto} disabled={disabled} onClick={() => input.current?.click()}>
          {selection ? 'Choose another' : photo.hasPhoto ? 'Change photo' : 'Add photo'}
        </ActionButton>
      </div>
    </div>
    {!selection && !photo.hasPhoto && <p className="matching-photo-formats">JPG, PNG or WebP · Up to 5 MB</p>}
    {!selection && photo.hasPhoto && <div className="matching-photo-gallery-action">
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
      void photo.reload().then(saved => { if (saved) { setReconcile(false); setSelection(null); } });
    }}>Reload photo before retrying</ActionButton>}
  </section>;
}
export function Profile() {
  const current = useCurrent(),
    facts = useProfileDetails();
  const photo = useProfilePhoto();
  const [search, setSearch] = useSearchParams();
  const draft = useRef<EditorDraft | null>(null);
  const [preview, setPreview] = useState<EditorDraft | null>(null);
  const [view, setView] = useState<"profile" | "preview">("profile");
  const adult = canShowDating(current.account.profile?.birthdate);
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
  const profile = current.account.profile;
  const photos = photo.gallery?.photos ?? [];
  const settingsCategory = settingsCategories.find(category => category[0] === requestedSection);
  if (requestedSection === 'settings')
    return <div className="account-page settings-page"><div className="pagehead"><h2>Settings</h2></div><div className="settings-profile-summary"><Avatar name={profile?.displayName ?? ''} url={photo.url}/><div><b>{profile?.displayName}</b><p>{current.session.user.email}</p></div></div><ProfileSettingsLinks/><Link className="account-logout" to="/logout">Sign out of Pebble</Link></div>;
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
      {!section && view === 'preview' ? profile && <OwnProfilePreview profile={profile} details={facts.details} photos={photos} adult={adult}/>
      : !section ? <div className="profile-overview">
        <div className="profile-summary"><ProfileCompletion profile={profile} hasPhoto={photo.hasPhoto}><Avatar name={profile?.displayName ?? ''} url={photo.url} large/></ProfileCompletion><div><h3>{profile?.displayName}</h3><p>{profile?.city || 'Add your home area'}</p></div><button className="btn light small profile-edit-button" aria-label="Edit profile" onClick={() => setSection('basics')}><Icon name="Edit"/>Edit</button></div>
        {profile?.bio && <p className="profile-saved-bio">{profile.bio}</p>}
        <ProfileFinishCard profile={profile} hasPhoto={photo.hasPhoto} onAddPhoto={() => {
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
          <button className="account-row" onClick={() => setSection('interests')}><span className="account-row-icon"><Icon name="Events"/></span><span className="account-row-copy"><b>Interests & availability</b><small>{profile?.interests.length ?? 0} interests · when you’re usually free</small></span><Icon name="ChevronRight"/></button>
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
          {facts.details && profile && <ProfileDraft initial={profile} initialFacts={facts.details} factsResource={facts} section={section === 'interests' ? 'interests' : 'basics'} done={closeEditor} draftRef={draft}/>}
        </div>
        {adult && section === 'dating' && <section className="account-edit-fields"><DatingPreferencesPanel view="profile" done={closeEditor}/></section>}
      </>}
      {preview && <Modal className="account-preview-modal" title="Preview" close={() => setPreview(null)}>
        <OwnProfilePreview profile={preview.profile} details={facts.details ? { ...facts.details, facts: preview.facts } : null}
          photos={photos} adult={adult} customization={preview.customization}/>
      </Modal>}
    </div>
  );
}

// A ring around the avatar shows how much of the profile is filled in.
function ProfileCompletion({ profile, hasPhoto, children }: { profile: SavedProfile | null; hasPhoto: boolean; children: ReactNode }) {
  const steps = [hasPhoto, !!profile?.bio?.trim(), !!profile?.city?.trim(), !!profile?.interests.length];
  const done = steps.filter(Boolean).length, percent = Math.round(done / steps.length * 100);
  return <div className={`profile-completion ${done === steps.length ? 'is-complete' : ''}`} style={{ '--completion': `${percent}%` } as CSSProperties}>
    {children}
    <span className="profile-completion-badge" aria-label={`Profile ${percent}% complete`}>{done === steps.length ? '✓' : `${done}/${steps.length}`}</span>
  </div>;
}

// The editor's current, possibly unsaved, choices.
type EditorDraft = { profile: SavedProfile; facts: ProfileDetails['facts']; customization: ProfileCustomizationValue };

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
  initial: SavedProfile;
  initialFacts: ProfileDetails;
  factsResource: ReturnType<typeof useProfileDetails>;
  section: 'basics' | 'interests';
  done: () => void;
  draftRef?: { current: EditorDraft | null };
}) {
  const current = useCurrent(), formId = useId(), navigate = useNavigate();
  const photo = useProfilePhoto(), writePhoto = useProfilePhotoWriter(), photoInput = useRef<HTMLInputElement>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const hasGallery = (photo.gallery?.photos.length ?? 0) > 1;
  const [photoDraft, setPhotoDraft] = useState<{ file: File | null; revision: number; primaryId: string | null; preview: string | null } | null>(null);
  const [photoReconcile, setPhotoReconcile] = useState(false);
  const saveLock = useRef(false);
  useEffect(() => {
    const url = photoDraft?.preview;
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [photoDraft]);
  const [source, setSource] = useState(initial);
  const [profile, setProfile] = useState(() => structuredClone(initial));
  const [facts, setFacts] = useState(() => structuredClone(initialFacts.facts));
  const custom = useProfileCustomization();
  const [customDraft, setCustomDraft] = useState<ProfileCustomizationValue | null>(null);
  const customValue = customDraft ?? custom.value;
  const customChanged = !!customDraft && !sameCustomization(customDraft, custom.value);
  const [invalidPrompt, setInvalidPrompt] = useState<string | null>(null);
  const changeCustom = (value: Partial<ProfileCustomizationValue>) => { setInvalidPrompt(null); setCustomDraft({ ...customValue, ...value }); };
  const adultDraft = canShowDating(initial.birthdate);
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
  if (source !== initial) {
    setSource(initial);
    setProfile(structuredClone(initial));
    setError('');
  }
  const update = (value: Partial<SaveProfile>) => setProfile(before => ({ ...before, ...value }));
  const busy = saving || current.busy || factsResource.busy;
  function stagePhoto(file: File | null) {
    if (busy || photo.loading || photo.error || !photo.gallery || photoReconcile) return;
    if (file && !acceptedPhoto(file)) {
      setError('Choose a JPEG, PNG or WebP image up to 5 MB.');
      return;
    }
    setError('');
    setPhotoDraft({ file, revision: photo.gallery.revision, primaryId: photo.gallery.photos[0]?.id ?? null, preview: file ? URL.createObjectURL(file) : null });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || saveLock.current) return;
    setError('');
    if (photoReconcile || photoDraft && (photo.loading || photo.error || !photo.gallery || photoDraft.revision !== photo.gallery.revision)) {
      setPhotoReconcile(true);
      setError('Reload the saved photo before saving again. Other profile drafts are still here.');
      return;
    }
    const parsed = SaveProfileSchema.safeParse(editableProfile(profile));
    const optional = ProfileFactsSchema.safeParse(facts);
    if (!parsed.success || !optional.success) {
      setError(!parsed.success ? parsed.error.issues[0].message : !optional.success ? optional.error.issues[0].message : 'Check your profile.');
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
      if (JSON.stringify(profile) !== JSON.stringify(initial)) { if (!await current.saveProfile(parsed.data)) return; wrote = true; }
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
        await writePhoto(photoDraft.file, photoDraft.revision, photoDraft.primaryId);
        setPhotoDraft(null);
        setPhotoReconcile(false);
      }
      haptic('success');
      toast('Profile saved');
      done();
    } catch (failure) {
      // A clear rejection (not a photo we can use, or the change limit) changed nothing, so there is nothing to reload.
      if (photoAttempted && failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && failure.code !== 'revision_conflict') {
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
          <Avatar name={profile.displayName} url={photoDraft ? photoDraft.preview : photo.url} large/>
          <div className="profile-edit-photo-actions">
            <ActionButton secondary disabled={busy || !!photoDraft || photoReconcile} onClick={() => setGalleryOpen(true)}>Manage photos</ActionButton>
            {!hasGallery && <ActionButton secondary disabled={busy || photo.loading || !!photo.error || !photo.gallery || photoReconcile} onClick={() => photoInput.current?.click()}>
              {(photoDraft ? !!photoDraft.file : photo.hasPhoto) ? 'Change photo' : 'Add photo'}
            </ActionButton>}
            {!hasGallery && (photoDraft ? !!photoDraft.file : photo.hasPhoto) &&
              <button className="account-edit-text is-danger" aria-label="Remove photo" type="button" disabled={busy || photo.loading || !!photo.error || photoReconcile} onClick={() => stagePhoto(null)}>Remove</button>}
          </div>
        </div>
        {galleryOpen && <PhotoGalleryEditor close={() => setGalleryOpen(false)}/>}
        <ResourceState loading={photo.loading} error={photo.error} reload={() => { void photo.reload(); }}/>
        <label hidden>Choose a photo<input ref={photoInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || photo.loading || !!photo.error || !photo.gallery || photoReconcile} onChange={event => { const file = event.target.files?.[0]; if (file) stagePhoto(file); event.target.value = ''; }}/></label>
      </section>}
      {photoDraft && <p className="account-note">Photo {photoDraft.file ? 'selection' : 'removal'} will be saved with Save changes.</p>}
      {photoReconcile && <ActionButton secondary disabled={busy || photo.loading} onClick={() => { void photo.reload().then(saved => { if (saved) { setPhotoDraft(null); setPhotoReconcile(false); setError('Saved photo reloaded. Any unsaved photo selection was discarded.'); } }); }}>Reload saved photo and discard photo draft</ActionButton>}
      <form id={formId} className="profile-draft" onSubmit={event => void save(event)}>
        <fieldset disabled={busy || !current.available}>
          <div hidden={section !== 'basics'}>
            <label>Display name<input required maxLength={120} autoComplete="nickname" value={profile.displayName} onChange={event => update({ displayName: event.target.value })}/></label>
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
            <label>Hometown<input aria-describedby="profile-hometown-note" maxLength={120} value={profile.city ?? ''} onChange={event => update({ city: event.target.value || null })}/></label>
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
          </div>
        </fieldset>
      </form>
      {section === 'interests' && <><div className="account-divider"/><h3 className="account-section-label">Weekly availability</h3></>}
      {section === 'interests' && <MatchingSchedule compact disabled={busy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>}
      {section === 'interests' && <FreeTimes disabled={busy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>}
      {current.error && <ActionButton secondary onClick={current.reload}>Reload account and replace draft before saving again</ActionButton>}
      {!factsResource.canWrite && <ActionButton secondary disabled={busy} onClick={() => { void factsResource.reload().then(saved => { if (saved) { setFacts(structuredClone(saved.facts)); setError(''); } }); }}>Reload saved optional details to replace this draft</ActionButton>}
    </div>
    <div className={`profile-save-bar ${dirty ? 'is-dirty' : ''}`}><ErrorMessage>{error || current.error || factsResource.error}</ErrorMessage>{dirty && <span className="profile-save-status" role="status">Unsaved changes</span>}<button className="btn light" type="button" disabled={busy} onClick={() => dirty ? setLeaving({ go: done }) : done()}>Cancel</button><button className="btn" form={formId} disabled={busy || !current.available}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    {dirty && dataRouter && <DraftHistoryGuard/>}
    {leaving && <DiscardDraft keep={() => setLeaving(null)} discard={leaving.go}/>}
  </div>;
}
