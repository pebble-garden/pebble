import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { FriendsPreferences } from "../../../shared/friends-search-preferences";
import type { SearchLocation } from "../../../shared/search-locations";
import {
  DatingProfileSchema,
  automaticDatingTargets,
  completeDatingProfile,
  datingNeedsClarification,
  type DatingProfile,
  type DatingSearch,
} from "../../../shared/dating";
import { useFriendsPreferences } from "../features/matchmaking/useFriendsPreferences";
import { matchingClient } from "./matching-client";
import { useDatingPreferences } from "../features/matchmaking/useDatingPreferences";
import { ErrorMessage, Icon, Modal, ResourceState } from "./common";
import { SharedProfileEditor } from './SharedProfileEditor';
import { useCurrent } from "./current";
import { LocationPicker } from './SearchAreaPicker';
import { datingLiveClient } from '../features/matchmaking/dating-live-client';
import { useAction } from './hooks';

type Bounds = Pick<FriendsPreferences, "ageMin" | "ageMax" | "radiusMiles">;
type SearchArea = FriendsPreferences["searchArea"];
// The picker takes the saved area as an id with its label, and hands back the location it made.
const pickedArea = (area: SearchArea) =>
  area.resolvedLocationRef ? { id: area.resolvedLocationRef, areaLabel: area.source === "temporary" ? area.areaLabel : "" } : null;
const savedArea = (location: SearchLocation): SearchArea =>
  ({ source: "temporary", areaLabel: location.areaLabel, resolvedLocationRef: location.id });
function BoundsFields({
  value,
  change,
}: {
  value: Bounds;
  change: (value: Bounds) => void;
}) {
  return (
    <>
      <fieldset className="preference-bounds">
        <legend>Who you’d like to meet</legend>
        <div className="formgrid">
          <label>
            Minimum age
            <input
              type="number"
              min={18}
              max={99}
              required
              value={value.ageMin}
              onChange={(event) =>
                change({ ...value, ageMin: +event.target.value })
              }
            />
          </label>
          <label>
            Maximum age
            <input
              type="number"
              min={18}
              max={99}
              required
              value={value.ageMax}
              onChange={(event) =>
                change({ ...value, ageMax: +event.target.value })
              }
            />
          </label>
        </div>
      </fieldset>
      <label>
        Distance · {value.radiusMiles} miles
        <input
          type="range"
          min={1}
          max={100}
          value={value.radiusMiles}
          onChange={(event) =>
            change({ ...value, radiusMiles: +event.target.value })
          }
        />
      </label>
    </>
  );
}
const defaultBounds: Bounds = { ageMin: 18, ageMax: 99, radiusMiles: 15 };
function AgeRange({ value, change, commit }: { value: Pick<Bounds, 'ageMin' | 'ageMax'>; change: (value: Pick<Bounds, 'ageMin' | 'ageMax'>) => void; commit: () => void }) {
  return <div className="friends-age-field">
    <div className="row between"><span>Age range</span><output aria-live="polite">{value.ageMin}–{value.ageMax}</output></div>
    <div className="friends-age-slider preference-slider" style={{ '--age-min': `${(value.ageMin - 18) / 81 * 100}%`, '--age-max': `${(value.ageMax - 18) / 81 * 100}%` } as CSSProperties}>
      <div className="friends-age-track"/>
      {(['ageMin', 'ageMax'] as const).map(key => <input key={key} type="range" min={18} max={99} step={1} aria-label={key === 'ageMin' ? 'Minimum age' : 'Maximum age'} value={value[key]}
        onChange={event => change({ ...value, [key]: key === 'ageMin' ? Math.min(+event.target.value, value.ageMax) : Math.max(+event.target.value, value.ageMin) })}
        onPointerUp={commit} onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) commit(); }} onBlur={commit}/>)}
    </div>
    <div className="row between friends-age-limits"><span>18</span><span>99</span></div>
  </div>;
}
function DistanceRange({ value, change, commit }: { value: number; change: (value: number) => void; commit: () => void }) {
  const id = useId();
  const distance = value === 100 ? '100+ miles' : `${value} ${value === 1 ? 'mile' : 'miles'}`;
  return <div className="dating-distance" style={{ '--distance': `${(value - 1) / 99 * 100}%` } as CSSProperties}>
    <div className="row between"><label htmlFor={id}>Distance</label><output>{distance}</output></div>
    <div className="distance-slider preference-slider"><div className="distance-track"/>
    <input id={id} type="range" min={1} max={100} value={value} aria-valuetext={distance}
      onChange={event => change(+event.target.value)} onPointerUp={commit} onBlur={commit}
      onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) commit(); }}/>
    </div>
    <div className="row between dating-distance-limits"><span>1 mile</span><span>100+ miles</span></div>
  </div>;
}
export function FriendsPreferencesPanel({ done, onSavingChange, finishSetup, submitLabel, areaOnly = false }: {
  done: () => void;
  onSavingChange?: (saving: boolean) => void;
  finishSetup?: () => Promise<string>;
  submitLabel?: string;
  areaOnly?: boolean;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  const [sharedField, setSharedField] = useState<'interests' | 'availability' | null>(null);
  const current = useCurrent(),
    resource = useFriendsPreferences(
      current.session.user.id,
      current.session.access_token,
      current.busy,
    );
  return (
    <>
      <ResourceState
        loading={resource.loading}
        error={resource.error}
        reload={() => void resource.reload().then(result => { if (result) setReloadKey(value => value + 1); })}
      />
      {resource.snapshot && areaOnly && <LocationPicker mode="friends" openInitially onClose={done}
        value={pickedArea(resource.snapshot.preferences?.searchArea ?? { source: 'home', resolvedLocationRef: null })}
        radiusMiles={resource.snapshot.preferences?.radiusMiles ?? defaultBounds.radiusMiles} disabled={!resource.canWrite}
        save={async location => {
          onSavingChange?.(true);
          try { return !!await resource.save({ expectedRevision: resource.snapshot!.revision,
            preferences: { ...(resource.snapshot!.preferences ?? { ...defaultBounds, goals: [] }), searchArea: savedArea(location) } }); }
          finally { onSavingChange?.(false); }
        }}/>
      }
      {resource.snapshot && !areaOnly && (
        <FriendsForm
          key={reloadKey}
          initial={
            resource.snapshot.preferences ?? {
              ...defaultBounds,
              goals: [],
              searchArea: { source: "home", resolvedLocationRef: null },
            }
          }
          disabled={!resource.canWrite}
          saving={resource.busy}
          done={done}
          submitLabel={submitLabel}
          editShared={setSharedField}
          verify={async () => {
            onSavingChange?.(true);
            try {
              if (finishSetup) return await finishSetup();
              const status = await matchingClient(current.session.access_token).friendsStatus();
              if (status.reason === 'preferences' && !(await matchingClient(current.session.access_token).matchingSetup()).friendsAreaReady) return 'Confirm a search area before finishing Friends setup.';
              if (status.reason === 'location') return 'Your saved search area has expired or changed. Confirm it again before finishing.';
              return '';
            } catch {
              return `Friends setup could not be confirmed. Your saved choices are kept. Tap “${submitLabel ?? 'Save'}” to try again.`;
            } finally { onSavingChange?.(false); }
          }}
          save={async (preferences) => {
            onSavingChange?.(true);
            try {
              return !!(await resource.save({
                expectedRevision: resource.snapshot!.revision,
                preferences,
              }));
            } finally { onSavingChange?.(false); }
          }}
        />
      )}
      {sharedField && <SharedProfileEditor field={sharedField} close={() => setSharedField(null)}/>}
    </>
  );
}
function FriendsForm({
  initial,
  disabled,
  save,
  saving,
  done,
  verify,
  submitLabel,
  editShared,
}: {
  initial: FriendsPreferences;
  disabled: boolean;
  save: (value: FriendsPreferences) => Promise<boolean>;
  saving: boolean;
  done: () => void;
  verify: () => Promise<string>;
  submitLabel?: string;
  editShared: (field: 'interests' | 'availability') => void;
}) {
  const current = useCurrent();
  const [value, setValue] = useState(initial),
    [validation, setValidation] = useState(""),
    [finishing, setFinishing] = useState(false);
  const latest = useRef(initial), confirmed = useRef(initial), locked = useRef(false);
  const finishingRef = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function commit(next = latest.current) {
    if (disabled || locked.current) return false;
    if (!next.searchArea.resolvedLocationRef) {
      setValidation('Confirm a search area before finishing Friends setup.');
      return false;
    }
    if (JSON.stringify(next) === JSON.stringify(confirmed.current)) return true;
    locked.current = true;
    setValidation('');
    try {
      if (!await save(next)) return false;
      confirmed.current = next;
      return JSON.stringify(latest.current) === JSON.stringify(next);
    }
    finally { locked.current = false; }
  }
  async function finish() {
    if (disabled || locked.current || finishingRef.current) return;
    finishingRef.current = true; setFinishing(true);
    try {
      if (!await commit() || !alive.current) return;
      setValidation('');
      const error = await verify();
      if (!alive.current) return;
      if (error) setValidation(error);
      else done();
    } finally {
      finishingRef.current = false;
      if (alive.current) setFinishing(false);
    }
  }
  function change(next: FriendsPreferences, apply = false) {
    latest.current = next;
    setValue(next);
    if (apply) void commit(next);
  }
  const profile = current.account?.profile;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const availability = profile?.availability.map(window => `${days[window.dow]} ${+window.start_time.slice(0,2) < 12 ? 'mornings' : +window.start_time.slice(0,2) < 17 ? 'afternoons' : 'evenings'}`);
  const goals = [...new Set(['New friends', 'Hangout crew', 'Study buddies', 'Activity partners', ...value.goals])];
  const selectedGoal = value.goals.length > 1 ? '__multiple__' : value.goals[0] ?? '';
  const locationPicker = (
    <LocationPicker
      mode="friends"
      value={pickedArea(value.searchArea)}
      radiusMiles={value.radiusMiles}
      disabled={disabled || saving || finishing}
      save={async location => {
        if (disabled || locked.current) return false;
        const next = { ...latest.current, searchArea: savedArea(location) };
        locked.current = true;
        try {
          if (!await save(next)) return false;
          confirmed.current = next;
          latest.current = next;
          setValue(next);
          setValidation('');
          return true;
        } finally { locked.current = false; }
      }}
    />
  );
  const matchFilters = <>
    <h3>Who you’d like to meet</h3>
    <AgeRange value={value} change={bounds => change({ ...latest.current, ...bounds })} commit={() => void commit()}/>
    <DistanceRange value={value.radiusMiles} change={radiusMiles => change({ ...latest.current, radiusMiles })} commit={() => void commit()}/>
    {!submitLabel && locationPicker}
    <label className="friends-goal">Friendship goal
      <select value={selectedGoal} onChange={event => change({ ...latest.current, goals: event.target.value ? [event.target.value] : [] }, true)}>
        <option value="">Any friendship goal</option>
        {value.goals.length > 1 && <option value="__multiple__">{value.goals.join(' · ')}</option>}
        {goals.map(goal => <option key={goal} value={goal}>{goal}</option>)}
      </select>
    </label>
  </>;
  return (
    <form className="friends-preferences-form" onSubmit={event => { event.preventDefault(); void finish(); }}>
      <fieldset disabled={disabled || finishing}>
        {submitLabel ? <>{locationPicker}<details className="setup-optional-preferences"><summary>Optional preferences</summary>{matchFilters}</details></> : matchFilters}
      </fieldset>
      {!submitLabel && <><section className="friends-shared-interests"><h4>Interests · shared with Profile</h4><p className="account-note">{profile?.interests.join(' · ') || 'Add your interests'}</p><button type="button" className="btn light" disabled={disabled || saving || finishing} onClick={() => editShared('interests')}>Edit interests</button></section>
      <section className="friends-shared-availability"><h4>Availability · shared with Profile</h4><div className="row between"><p className="account-note">{[...new Set(availability)].join(', ') || 'Add your availability'}</p><button type="button" className="text-link" disabled={disabled || saving || finishing} onClick={() => editShared('availability')}>Edit availability</button></div></section></>}
      <ErrorMessage>{validation}</ErrorMessage>
      {saving && <p role="status" className="account-note">Saving preferences…</p>}
      <button className="btn" disabled={disabled || saving || finishing}>{finishing ? 'Checking setup…' : submitLabel ?? 'Done'}</button>
    </form>
  );
}
export function DatingPreferencesPanel({ done, view = 'all', onSavingChange, finishSetup, areaOnly = false }: { done: () => void; view?: 'all' | 'profile' | 'setup'; onSavingChange?: (saving: boolean) => void; finishSetup?: () => Promise<string>; areaOnly?: boolean }) {
  const [reloadKey, setReloadKey] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false), [detailsBusy, setDetailsBusy] = useState(false);
  const [finishing, setFinishing] = useState(false), [finishError, setFinishError] = useState('');
  const finishLock = useRef(false);
  const pause = useAction();
  const [pauseUncertain, setPauseUncertain] = useState(false);
  const current = useCurrent(),
    resource = useDatingPreferences(
      current.session.user.id,
      current.session.access_token,
      current.busy,
    );
  async function savePreferences(profile: DatingProfile, search: DatingSearch, notify = true) {
    if (!resource.snapshot) return false;
    if (notify) onSavingChange?.(true);
    const nextProfile = automaticDatingTargets(profile) !== null ? { ...profile, clarifiedTargets: [] } : profile;
    try { return !!await resource.save({ expectedProfileRevision: resource.snapshot.profileRevision, expectedSearchRevision: resource.snapshot.searchRevision, profile: nextProfile, search }); }
    finally { if (notify) onSavingChange?.(false); }
  }
  return (
    <>
      <ResourceState
        loading={resource.loading}
        error={resource.error}
        reload={() => void resource.reload().then(result => { if(result) { setReloadKey(value => value + 1); setPauseUncertain(false); } })}
      />
      <ErrorMessage>{finishError}</ErrorMessage>
      {resource.snapshot?.profile.enabled && (
        <div className="account-note"><p>Pause Dating to edit preferences. Your profile stays paused until you start discovery again.</p>
          <button type="button" className="btn light" disabled={pause.busy || resource.busy || resource.loading || pauseUncertain} onClick={() => {
            onSavingChange?.(true);
            void pause.run(async () => {
              setPauseUncertain(true);
              await datingLiveClient(current.session.access_token).enable({ enabled: false,
                expectedProfileRevision: resource.snapshot!.profileRevision, expectedSearchRevision: resource.snapshot!.searchRevision });
              if (await resource.reload()) setPauseUncertain(false);
            }).finally(() => onSavingChange?.(false));
          }}>{pause.busy ? 'Pausing…' : 'Pause Dating to edit'}</button>
        </div>
      )}
      <ErrorMessage>{pause.error}</ErrorMessage>
      {pauseUncertain && !pause.busy && <><p role="status">Reload Dating preferences to check whether Dating was paused.</p><button type="button" className="btn light" disabled={resource.loading} onClick={() => void resource.reload().then(result => { if (result) { setPauseUncertain(false); setReloadKey(value => value + 1); } })}>Reload Dating preferences</button></>}
      {resource.snapshot && areaOnly && !resource.snapshot.profile.enabled && <LocationPicker mode="dating" openInitially onClose={done}
        value={pickedArea(resource.snapshot.search?.searchArea ?? { source: 'home', resolvedLocationRef: null })}
        radiusMiles={resource.snapshot.search?.radiusMiles ?? defaultBounds.radiusMiles} disabled={!resource.canWrite || pause.busy}
        save={location => savePreferences(resource.snapshot!.profile, { ...(resource.snapshot!.search ?? defaultBounds), searchArea: savedArea(location) })}/>}
      {resource.snapshot && view === 'all' && !areaOnly && <DatingSearchForm key={reloadKey} initialProfile={resource.snapshot.profile} initialSearch={resource.snapshot.search ?? { ...defaultBounds, searchArea: { source: 'home', resolvedLocationRef: null } }} disabled={!resource.canWrite} saving={resource.busy} save={savePreferences} done={done} editDetails={() => setDetailsOpen(true)}/>}
      {detailsOpen && <Modal title="Dating details" close={() => { if (!detailsBusy) setDetailsOpen(false) }}>
        <DatingPreferencesPanel view="profile" onSavingChange={setDetailsBusy} done={() => { setDetailsOpen(false); void resource.reload().then(result => { if (result) setReloadKey(value => value + 1); }); }}/>
      </Modal>}
      {resource.snapshot && view !== 'all' && (
        <DatingForm
          view={view}
          cancel={done}
          saving={resource.phase === 'saving' || finishing}
          key={`${resource.snapshot.profileRevision}:${resource.snapshot.searchRevision}`}
          initialProfile={resource.snapshot.profile}
          initialSearch={
            resource.snapshot.search ?? {
              ...defaultBounds,
              searchArea: { source: "home", resolvedLocationRef: null },
            }
          }
          disabled={!resource.canWrite || finishing}
          submitLabel={finishSetup ? 'Save and start Dating' : undefined}
            save={async (profile, search) => {
              if (finishLock.current) return false;
              finishLock.current = true;
              setFinishing(true); setFinishError(''); onSavingChange?.(true);
              try {
                if (!await savePreferences(profile, search, false)) return false;
                // The final labeled save also opts in, after checking fresh revisions.
                const error = await finishSetup?.();
                if (error) { setFinishError(error); return false; }
                done(); return true;
              } catch (error) {
                setFinishError(error instanceof Error ? error.message : 'Dating could not be started. Check your saved preferences and try again.');
                return false;
              } finally { finishLock.current = false; setFinishing(false); onSavingChange?.(false); }
            }}
        />
      )}
    </>
  );
}
function DatingSearchForm({ initialProfile, initialSearch, disabled, saving, save, done, editDetails }: {
  initialProfile: DatingProfile; initialSearch: DatingSearch; disabled: boolean; saving: boolean;
  save: (profile: DatingProfile, search: DatingSearch) => Promise<boolean>; done: () => void;
  editDetails: () => void;
}) {
  const profile = initialProfile;
  const [search, setSearch] = useState(initialSearch), [validation, setValidation] = useState('');
  const latest = useRef({ profile: initialProfile, search: initialSearch }), confirmed = useRef({ profile: initialProfile, search: initialSearch }), locked = useRef(false);
  async function commit(next = latest.current) {
    if (JSON.stringify(next) === JSON.stringify(confirmed.current)) return true;
    if (disabled || locked.current) return false;
    if (!next.search.searchArea.resolvedLocationRef) { setValidation('Choose a search result to confirm your area before preferences can apply.'); return false; }
    setValidation(''); locked.current = true;
    try { if (await save(next.profile, next.search)) { confirmed.current = next; return true; } return false; }
    finally { locked.current = false; }
  }
  function changeSearch(next: DatingSearch, apply = false) { latest.current = { ...latest.current, search: next }; setSearch(next); if (apply) void commit(); }
  return <form className="dating-search-form" onSubmit={event => { event.preventDefault(); void commit().then(ok => { if (ok) done(); }); }}>
    <fieldset disabled={disabled}>
      <h3>Who you’d like to meet</h3>
      <AgeRange value={search} change={bounds => changeSearch({ ...latest.current.search, ...bounds })} commit={() => void commit()}/>
      <DistanceRange value={search.radiusMiles} change={radiusMiles => changeSearch({ ...latest.current.search, radiusMiles })} commit={() => void commit()}/>
      <LocationPicker mode="dating" value={pickedArea(search.searchArea)} radiusMiles={search.radiusMiles} disabled={disabled || saving}
        save={async location => {
          const next = { ...latest.current, search: { ...latest.current.search, searchArea: savedArea(location) } };
          if (!await commit(next)) return false;
          latest.current = next; setSearch(next.search); return true;
        }}/>
    </fieldset>
    <ErrorMessage>{validation}</ErrorMessage>
    {saving && <p className="account-note" role="status">Saving preferences…</p>}
    <section className="dating-preference-summary"><h3>Your Dating profile</h3><dl>
      <div><dt>Your intention</dt><dd>{profile.intent || 'Not set'}</dd></div><div><dt>Relationship style</dt><dd>{profile.style || 'Not set'}</dd></div>
    </dl><button type="button" className="text-link" disabled={saving} onClick={editDetails}>Edit profile details <Icon name="ChevronRight"/></button></section>
    <button className="btn" disabled={saving}>Done</button>
  </form>;
}
function DatingForm({
  initialProfile,
  initialSearch,
  disabled,
  save,
  view = 'all',
  cancel,
  saving = false,
  submitLabel,
}: {
  initialProfile: DatingProfile;
  initialSearch: DatingSearch;
  disabled: boolean;
  save: (profile: DatingProfile, search: DatingSearch) => Promise<boolean>;
  view?: 'all' | 'profile' | 'setup';
  cancel?: () => void;
  saving?: boolean;
  submitLabel?: string;
}) {
  const [profile, setProfile] = useState(initialProfile),
    [search, setSearch] = useState(initialSearch),
    [validation, setValidation] = useState('');
  const establishedIdentityChanged =
    !!(initialProfile.gender || initialProfile.sexuality) &&
    (profile.gender !== initialProfile.gender ||
      profile.sexuality !== initialProfile.sexuality);
  function identity(key: "gender" | "sexuality", value: string) {
    setProfile({ ...profile, [key]: value, clarifiedTargets: [] });
  }
  return (
    <form className={view === 'profile' ? 'profile-editor' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (view === 'setup' && (!search.searchArea.resolvedLocationRef || !completeDatingProfile(profile) && !establishedIdentityChanged)) {
          setValidation('Complete your Dating details and confirm a search area.');
          return;
        }
        setValidation('');
        void save(profile, search);
      }}
    >
      <fieldset disabled={disabled}>
        {view === 'all' && <h3>Your Dating profile</h3>}
        {(["gender", "sexuality"] as const).map((key) => {
          const options =
            key === "gender"
              ? ["Man", "Woman", "Nonbinary", "Other", "Prefer not to say"]
              : [
                  "Straight",
                  "Gay",
                  "Lesbian",
                  "Bisexual",
                  "Pansexual",
                  "Asexual",
                  "Queer",
                  "Other",
                  "Prefer not to say",
                ];
          return (
            <div key={key}><label>
              {key === "gender" ? "Gender" : "Sexuality"}
              <select
                value={profile[key]}
                onChange={(event) => identity(key, event.target.value)}
              >
                <option value="">Choose</option>
                {[
                  ...new Set([
                    ...options,
                    ...(profile[key] ? [profile[key]] : []),
                  ]),
                ].map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>{view === 'profile' && <label className="account-check"><input type="checkbox" checked={profile.visibility[key]} onChange={event => setProfile({ ...profile, visibility: { ...profile.visibility, [key]: event.target.checked } })}/>Show {key} in Dating</label>}</div>
          );
        })}
        {establishedIdentityChanged && datingNeedsClarification(profile) ? (
          <p className="account-note">
            Save your identity change first, then reopen preferences to confirm
            who you’d like to meet.
          </p>
        ) : datingNeedsClarification(profile) ? (
          <fieldset
            disabled={!profile.gender || !profile.sexuality}
          >
            <legend>Who would you like to meet?</legend>
            {[
              "Man",
              "Woman",
              "Nonbinary",
              ...profile.clarifiedTargets.filter(
                (item) => !["Man", "Woman", "Nonbinary"].includes(item),
              ),
            ].map((target) => (
              <label className="check-row" key={target}>
                <input
                  type="checkbox"
                  checked={profile.clarifiedTargets.includes(target)}
                  onChange={(event) =>
                    setProfile({
                      ...profile,
                      clarifiedTargets: event.target.checked
                        ? [...profile.clarifiedTargets, target]
                        : profile.clarifiedTargets.filter(
                            (item) => item !== target,
                          ),
                    })
                  }
                />
                {target}
              </label>
            ))}
          </fieldset>
        ) : null}
        {view === 'profile' && <><label>Height · inches (optional)<input type="number" min={24} max={107} value={profile.heightInches ?? ''} onChange={event => setProfile({ ...profile, heightInches: event.target.value ? +event.target.value : null })}/></label><label className="account-check"><input type="checkbox" checked={profile.visibility.height} onChange={event => setProfile({ ...profile, visibility: { ...profile.visibility, height: event.target.checked } })}/>Show height in Dating</label></>}
        <label>
          Looking for
          <select
            value={profile.intent}
            onChange={(event) =>
              setProfile({
                ...profile,
                intent: event.target.value as DatingProfile["intent"],
              })
            }
          >
            {DatingProfileSchema.shape.intent.options.map((option) => (
              <option key={option} value={option}>
                {option || "Choose an intention"}
              </option>
            ))}
          </select>
        </label>
        <label>
          Relationship style
          <select
            value={profile.style}
            onChange={(event) =>
              setProfile({
                ...profile,
                style: event.target.value as DatingProfile["style"],
              })
            }
          >
            {DatingProfileSchema.shape.style.options.map((option) => (
              <option key={option} value={option}>
                {option || "Choose a style"}
              </option>
            ))}
          </select>
        </label>
        {view === 'all' && <><label>
          Height · inches (optional)
          <input
            type="number"
            min={24}
            max={107}
            value={profile.heightInches ?? ""}
            onChange={(event) =>
              setProfile({
                ...profile,
                heightInches: event.target.value ? +event.target.value : null,
              })
            }
          />
        </label>
        <fieldset>
          <legend>Show on your profile</legend>
          {(["gender", "sexuality", "height"] as const).map((key) => (
            <label className="check-row" key={key}>
              <input
                type="checkbox"
                checked={profile.visibility[key]}
                onChange={(event) =>
                  setProfile({
                    ...profile,
                    visibility: {
                      ...profile.visibility,
                      [key]: event.target.checked,
                    },
                  })
                }
              />
              {key}
            </label>
          ))}
        </fieldset></>}
        {view !== 'profile' && <>
          <LocationPicker
            mode="dating"
            value={pickedArea(search.searchArea)}
            radiusMiles={search.radiusMiles}
            disabled={disabled || saving}
            save={async location => {
              const next = { ...search, searchArea: savedArea(location) };
              if (view !== 'setup' && !await save(profile, next)) return false;
              setSearch(next); return true;
            }}/>
          <details className="setup-optional-preferences"><summary>Optional preferences</summary>
            <BoundsFields value={search} change={bounds => setSearch({ ...search, ...bounds })}/>
          </details>
        </>}
        {view === 'setup' && submitLabel && <p className="account-note">Your profile will appear in Dating. You can pause from Discover anytime.</p>}
        {view !== 'profile' && <><ErrorMessage>{validation}</ErrorMessage><button className="btn" disabled={saving}>{saving ? 'Saving…' : submitLabel ?? (view === 'setup' ? 'Continue' : 'Save Dating preferences')}</button></>}
      </fieldset>
      {view === 'profile' && <div className="dating-profile-actions"><button type="button" className="btn light" disabled={saving} onClick={cancel}>Cancel</button><button className="btn" disabled={disabled}>{saving ? 'Saving…' : 'Save changes'}</button></div>}
    </form>
  );
}
