import { PasswordField } from "../../auth/PasswordField";
import { canShowDating } from './age-visibility'
import { useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import type { SettingsValues } from "../../../../shared/settings";
import { changeEmail, changePassword, signInMethods } from "../../auth/auth-client";
import { validPassword } from "../../auth/credential-policy";
import { useSettings } from "./useSettings";
import { PushNotificationsToggle } from "./PushNotificationsToggle";
import { useAction } from "../../ui/hooks";
import { ErrorMessage, Icon, Modal, ResourceState } from "../../ui/common";
import { useCurrent } from "../../auth/current";
import { Blocklist } from "./Safety";
import { settingsCategories } from './settings-navigation';
import { MatchingSchedule } from '../matchmaking/MatchingSchedule';
import { PageSkeleton } from '../../ui/loading/PageSkeleton';
import { toast } from '../../ui/feedback';
import { DeleteAccountPanel } from './DeleteAccountPanel';

type SwitchName = Exclude<keyof SettingsValues, 'availability'>;
// `availability` is stored but nothing reads it, so it has no switch: the schedule's own switch
// decides whether shared times are shown.
const switchLabels: Record<SwitchName, string> = {
  notifications: "Notifications",
  discoverable: "Discovery",
  location: "Allow device location for search areas",
  messages: "Message notifications",
  matches: "Match notifications",
  friendsDiscovery: "Friends discovery",
  datingDiscovery: "Dating discovery",
};

// Switches save as soon as they change. A failed save keeps the choice visible until the saved
// preferences are reloaded.
function SettingSwitches({
  resource,
  names,
  note,
  saved,
}: {
  resource: ReturnType<typeof useSettings>;
  names: SwitchName[];
  note: string;
  saved: string;
}) {
  const [notice, setNotice] = useState("");
  const { settings } = resource;
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <fieldset disabled={!resource.canWrite}>
        {settings && names.map((name) => (
          <label className="settings-switch" key={name}>
            <span>{switchLabels[name]}</span>
            <input
              type="checkbox"
              role="switch"
              checked={settings[name]}
              onChange={(event) => {
                setNotice("");
                void resource.save({ [name]: event.target.checked }).then((ok) => {
                  if (!ok) return;
                  setNotice(saved);
                  toast("Saved");
                });
              }}
            />
          </label>
        ))}
        <p className="account-note">{note}</p>
      </fieldset>
      {notice && <p role="status">{notice}</p>}
    </form>
  );
}
function SettingPanels({ category, title }: { category: 'discovery' | 'notifications'; title: string }) {
  const current = useCurrent(),
    resource = useSettings(current.session.user.id);
  const adult = canShowDating(current.account?.profile?.birthdate);
  return (
    <>
      <section className="account-panel">
        <h3>{category === 'notifications' ? 'Activity notifications' : 'Discovery & location'}</h3>
        {category === 'notifications' && <PushNotificationsToggle />}
        <SettingSwitches
          resource={resource}
          names={category === 'notifications' ? ['notifications'] : ['discoverable', 'location']}
          note={category === 'discovery' ? '“Use my current location” asks for device permission and enables this setting when you allow access. You can also search or move the map to choose an area.' : 'Choose whether to receive activity notifications. Delivery depends on your device and notification permissions.'}
          saved="Preferences saved."
        />
      </section>
      <section className="account-panel">
        <h3>{title} preferences</h3>
        <ResourceState
          loading={resource.loading && !resource.settings}
          error={resource.error}
          reload={resource.reload}
          skeleton={<PageSkeleton view="settings" label="Loading saved preferences"/>}
        />
        {resource.settings && (
          <SettingSwitches
            resource={resource}
            names={category === 'notifications' ? ['messages', 'matches'] : adult ? ['friendsDiscovery', 'datingDiscovery'] : ['friendsDiscovery']}
            note={category === 'discovery' ? 'Global discovery takes priority. Pausing a mode keeps existing chats available.' : 'Global notification preferences take priority. Saving a preference doesn’t verify delivery.'}
            saved="Detailed preferences saved."
          />
        )}
      </section>
    </>
  );
}
function Credentials() {
  const current = useCurrent(),
    action = useAction(),
    [email, setEmail] = useState(""),
    [currentPassword, setCurrentPassword] = useState(""),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [notice, setNotice] = useState(""),
    [methods, setMethods] = useState<string[] | null>(null),
    [unavailable, setUnavailable] = useState(false),
    [deleting, setDeleting] = useState(false);
  const address = current.session.user.email;
  useEffect(() => {
    let live = true;
    void signInMethods().then(
      (found) => { if (live) setMethods(found); },
      () => { if (live) setUnavailable(true); },
    );
    return () => { live = false; };
  }, []);
  // An account that only signs in with Google has no password to confirm a change with.
  const passwordless = methods !== null && !methods.includes("credential");
  return (
    <section className="account-group credential-settings">
      <details className="account-row-details"><summary className="account-row"><span><b>Email</b><small>{address || "Your account email"}</small></span><Icon name="ChevronRight"/></summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setNotice("");
          void action.run(async () => {
            const next = email.trim();
            if (next.toLowerCase() === address.toLowerCase())
              throw new Error("That is already your email.");
            await changeEmail(next);
            setEmail("");
            setNotice(
              "Check your current inbox to approve the change. We then send a link to the new address.",
            );
          });
        }}
      >
        <fieldset disabled={action.busy}>
          <label>
            New email
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoComplete="email"
            />
          </label>
          <button className="btn light">Change email</button>
        </fieldset>
      </form>
      </details>
      <div className="account-row"><span><b>Sign-in methods</b><small>{methods === null ? (unavailable ? "Provider information unavailable" : "Loading…") : methods.map((method) => (method === "credential" ? "password" : method)).join(", ") || "Provider information unavailable"}</small></span></div>
      <details className="account-row-details"><summary className="account-row"><span><b>Change password</b><small>Confirm your identity before changing it.</small></span><Icon name="ChevronRight"/></summary>
      {passwordless ? (
        <p className="account-note">
          This account signs in with Google and has no password yet. To set one,{" "}
          <Link to={`/auth/forgot-password?${new URLSearchParams({ email: address })}`}>send yourself a reset link</Link>.
        </p>
      ) : (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setNotice("");
          void action.run(async () => {
            if (!validPassword(password) || password !== confirmation)
              throw new Error(
                "Use 8–128 characters and make sure both passwords match.",
              );
            await changePassword(currentPassword, password);
            setCurrentPassword("");
            setPassword("");
            setConfirmation("");
            setNotice("Password updated. Your other devices are signed out.");
          });
        }}
      >
        <fieldset disabled={action.busy}>
          <PasswordField
              label="Current password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              required
            />
          <PasswordField
              label="New password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          <PasswordField
              label="Confirm password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              required
            />
          <button className="btn light">Update password</button>
        </fieldset>
      </form>
      )}
      </details>
      <ErrorMessage>{action.error}</ErrorMessage>
      {notice && <p role="status">{notice}</p>}
      <Link className="account-row" to="/logout"><span><b>Sign out</b><small>End your session on this device</small></span><Icon name="ChevronRight"/></Link>
      <button type="button" className="account-row" onClick={() => setDeleting(true)}><span><b>Delete account</b><small>Permanently remove your account</small></span><Icon name="ChevronRight"/></button>
      {deleting && <Modal variant="sheet" title="Delete account" close={() => setDeleting(false)}><DeleteAccountPanel close={() => setDeleting(false)} /></Modal>}
    </section>
  );
}
export function ProfileSettingsLinks() {
  const adult=canShowDating(useCurrent().account?.profile?.birthdate);
  return <div className="account-group profile-settings-links">{settingsCategories.map(([id, title, detail, icon]) => <Link className="account-row" key={id} to={`/profile?section=${id}`}><span className="account-row-icon"><Icon name={icon}/></span><span className="account-row-copy"><b>{title}</b><small>{id==='discovery'&&!adult?'Friends & location':detail}</small></span><Icon name="ChevronRight"/></Link>)}</div>;
}

export function Settings() {
  const [search] = useSearchParams();
  const category = settingsCategories.find(item => item[0] === search.get('section'));
  return <Navigate replace to={category ? `/profile?section=${category[0]}` : '/profile?section=settings'}/>;
}

export function ProfileSettings({ section }: { section: string }) {
  const current = useCurrent();
  const category = settingsCategories.find(item => item[0] === section);
  if (!category) return <Navigate replace to="/profile"/>;
  return (
    <div className="account-page settings-page">
      <Link className="account-back" to="/profile?section=settings"><Icon name="Back"/>Settings</Link>
      <div className="pagehead"><h2>{category[1]}</h2></div>
      <div className="settings-detail" key={category[0]}>
          {(category[0] === 'discovery' || category[0] === 'notifications') && <SettingPanels category={category[0]} title={category[1]}/>}
          {category[0] === 'privacy' && <section className="account-panel">
            <h3>Shared availability</h3>
            <p className="account-note">Manage shared-time explanations below or in Edit profile → Interests & Availability. Both places use the same setting. Weekly time windows are edited in your profile.</p>
            <MatchingSchedule disabled={current.busy} onSaved={() => window.dispatchEvent(new Event('pebble:matching-changed'))}/>
          </section>}
          {category[0] === 'discovery' && <div className="account-group"><Link className="account-row" to="/matchmaking?mode=friends&preferences=true"><span><b>Friends preferences</b><small>Who you’d like to meet & search area</small></span><Icon name="ChevronRight"/></Link>{canShowDating(current.account?.profile?.birthdate) && <Link className="account-row" to="/matchmaking?mode=dating&preferences=true"><span><b>Dating preferences</b><small>Who you’d like to date & search area</small></span><Icon name="ChevronRight"/></Link>}</div>}
          {category[0] === 'account' && <Credentials/>}
          {category[0] === 'safety' && <Blocklist/>}
          {(category[0] === 'privacy' || category[0] === 'safety') && <section className="account-panel">
            <h3>Help & privacy</h3>
            <p>
              For support, account deletion or a data request, use the contact
              information in our <Link to="/privacy">Privacy Policy</Link>.
            </p>
            <div className="row wrap">
              <Link to="/terms">Terms</Link>
              <Link to="/privacy">Privacy</Link>
              <Link to="/cookies">Cookies</Link>
            </div>
          </section>}
      </div>
    </div>
  );
}
