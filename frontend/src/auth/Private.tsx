import { CurrentContext } from "./current";
import { useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { useAccountSummary } from "./useAccountSummary";
import { safeReturnTo } from "./returnTo";
import type { Session } from "./session-store";
import { signOutOfApp } from "./signOut";
import { ActionButton, Brand, ErrorMessage, Modal, ResourceState } from "@pebble/ui";
import { useAction } from "../data/request-hooks";
import { BootLoading } from '../mobile/startup/BootLoading';
import { meetsMinimumAge } from '../features/account/age-visibility';
import { DeleteAccountPanel } from '../features/account/DeleteAccountPanel';

// Signing out clears the session, and Private then sends the browser to the sign-in screen.
function SignOutButton() {
  const action = useAction();
  return <>
    <ErrorMessage>{action.error}</ErrorMessage>
    <ActionButton
      secondary
      disabled={action.busy}
      onClick={() => { void action.run(signOutOfApp); }}
    >
      Sign out
    </ActionButton>
  </>;
}

// Existing auth-screen layout: admission failure retains support and deletion.
function AdultAdmission() {
  const [deleting, setDeleting] = useState(false);
  return <main className="auth-screen"><Brand /><h1>Pebble is for adults 18 and older</h1>
    <p>Your saved birthdate does not meet the age requirement. Contact support if it is incorrect.</p>
    <a href="mailto:support@pebble.garden">Contact support</a>
    <ActionButton secondary onClick={() => setDeleting(true)}>Delete account</ActionButton>
    <SignOutButton />
    {deleting && <Modal variant="sheet" title="Delete account" close={() => setDeleting(false)}><DeleteAccountPanel close={() => setDeleting(false)} /></Modal>}
  </main>;
}

export function Private({ session }: { session: Session | null }) {
  const location = useLocation();
  if (!session)
    return (
      <Navigate
        replace
        to={`/login?${new URLSearchParams({ returnTo: safeReturnTo(location.pathname + location.search) ?? "/" })}`}
      />
    );
  return (
    <AccountLoader key={session.user.id} session={session}>
      <Outlet />
    </AccountLoader>
  );
}
function AccountLoader({
  session,
  children,
}: {
  session: Session;
  children: ReactNode;
}) {
  const account = useAccountSummary(session.user.id),
    location = useLocation();
  if (!account.account && account.loading && !account.error) return <BootLoading />;
  if (!account.account)
    return (
      <main className="auth-screen">
        <Brand />
        <ResourceState
          loading={account.loading}
          error={account.error}
          reload={account.reload}
        />
        <SignOutButton />
      </main>
    );
  const { profile, onboarded } = account.account;
  if (profile?.birthdate && !meetsMinimumAge(profile.birthdate)) return <AdultAdmission />;
  if (!onboarded && location.pathname !== "/onboarding")
    return (
      <Navigate
        replace
        to={`/onboarding?${new URLSearchParams({ returnTo: safeReturnTo(location.pathname + location.search) ?? "/" })}`}
      />
    );
  return (
    <CurrentContext.Provider value={{ ...account, account: account.account, session }}>
      {children}
    </CurrentContext.Provider>
  );
}
