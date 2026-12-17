import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useQueryClient } from '@tanstack/react-query';
import { prefetchNavigation } from '../data/navigation';
import { useCurrent } from '../ui/current';
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { useCachedLoad } from "../data/useCachedLoad";
import { MessagingActivitySchema } from "../../../shared/messaging";
import { messagingRequest } from "../features/messaging/client";
import { useSession } from "../auth/useSession";
import { signOutLocally } from "../auth/signOut";
import NativeBridge from "../platform/NativeBridge";
import { SessionQueryProvider } from "../data/SessionQueryProvider";
import { Private } from "../ui/session";
import { Auth, AuthCallback } from "../ui/Auth";
import { Discover } from "../ui/Discover";
import { Profile } from "../ui/Profile";
import { Onboarding } from "../ui/Onboarding";
import { Settings } from "../ui/Settings";
import { Events, EventDetail } from "../ui/Events";
import { EventGroup } from './EventGroup';
import { Messages } from "../ui/Messages";
import { Requests } from "../ui/Requests";
import { Activity } from "../ui/Activity";
import { Garden } from "../features/garden/Garden";
import { retainGardenFor } from '../features/garden/state';
import { BootLoading } from '../ui/loading/BootLoading';
import { Legal } from "../ui/Public";
import { useAction } from "../ui/hooks";
import {
  ActionButton,
  Brand,
  Empty,
  ErrorMessage,
  Icon,
} from "../ui/common";
import PushBridge from "../platform/PushBridge";
import { useUsageHeartbeat } from "../features/usage/tracker";
import { prefersReducedMotion } from "../ui/feedback";
import { Toaster } from "../ui/FeedbackUi";

const DevelopmentNavigator = import.meta.env.DEV || import.meta.env.VITE_DEV_TOOLS === 'true'
  ? lazy(() => import('./DevelopmentNavigator'))
  : null;

function Shell() {
  const client = useQueryClient(), current = useCurrent();
  useUsageHeartbeat(current.session.access_token);
  useEffect(() => {
    const warm = () => { prefetchNavigation(client, '/events', current.session.access_token); prefetchNavigation(client, '/messages', current.session.access_token); };
    if ('requestIdleCallback' in window) {
      const idle = window.requestIdleCallback(warm, { timeout: 1000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = setTimeout(warm, 300);
    return () => clearTimeout(timer);
  }, [client, current.session.access_token]);
  const location = useLocation(),
    garden = ["/home", "/community"].includes(location.pathname),
    inChat = location.pathname === '/messages/chat';
  const main = useRef<HTMLElement>(null);
  const previous = useRef<{ tab: string; depth: number } | null>(null);
  // Animate the content area without remounting the routed screen: tabs
  // cross-fade, deeper screens slide in from the right and back from the left.
  useLayoutEffect(() => {
    const next = routePlace(location.pathname, location.search);
    const before = previous.current;
    previous.current = next;
    if (!before || !main.current || prefersReducedMotion() || typeof main.current.animate !== 'function') return;
    if (before.tab === next.tab && before.depth === next.depth) return;
    // Event cards morph into the detail cover via a view transition instead.
    if (before.tab === 'events' && next.tab === 'events') return;
    const shift = before.tab !== next.tab ? 0 : next.depth > before.depth ? 28 : -28;
    // Offsets, not transforms: a transform would re-anchor fixed bars
    // (navigation, save and action bars) to the moving content.
    main.current.animate(
      shift ? [{ opacity: 0.4, left: `${shift}px` }, { opacity: 1, left: '0px' }]
        : [{ opacity: 0, top: '6px' }, { opacity: 1, top: '0px' }],
      { duration: shift ? 260 : 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }, [location.pathname, location.search]);
  const activity = useCachedLoad(
    useCallback(
      (signal) =>
        messagingRequest("/activity", MessagingActivitySchema, { signal }),
      [],
    ),
    ["activity"], 2000,
  );
  useEffect(() => {
    window.addEventListener("pebble:activity-changed", activity.reload);
    return () =>
      window.removeEventListener("pebble:activity-changed", activity.reload);
  }, [activity.reload]);
  const links = [
    ["Garden", "/home"],
    ["Events", "/events"],
    ["Discover", "/matchmaking"],
    ["Messages", "/messages"],
    ["Profile", "/profile"],
  ];
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className={`shell ${inChat ? "in-chat" : ""}`}>
        <nav className="app-navigation" aria-label="Main navigation">
          <Brand />
          {links.map(([label, to]) => label === 'Garden' ? (
            <Link key={label} to={to} className={garden ? 'active' : undefined} aria-current={garden ? 'page' : undefined}><Icon name={label}/><span>{label}</span></Link>
          ) : (
            <NavLink key={label} to={to} onPointerEnter={() => prefetchNavigation(client, to, current.session.access_token)} onFocus={() => prefetchNavigation(client, to, current.session.access_token)}>
              <Icon name={label} />
              <span>{label}</span>
              {label === "Messages" &&
                activity.value &&
                activity.value.incomingRequests +
                  activity.value.unreadConversations >
                  0 && (
                  <span className="activity-dot" aria-label="Unread activity" />
                )}
            </NavLink>
          ))}
          <div className="sub">
            <NavLink to="/matches">Matches &amp; Plans</NavLink>
            <NavLink to="/activity">Activity</NavLink>
            <Link className={location.pathname === "/profile" && location.search.includes("section=settings") ? "active" : undefined} to="/profile?section=settings">Settings</Link>
          </div>
        </nav>
        <main ref={main} id="main" className={garden ? "sky-garden-main" : location.pathname === '/matchmaking' ? 'mobile-dating-main' : ''}>
          <Outlet />
        </main>
      </div>
      <Toaster />
    </>
  );
}
function routePlace(pathname: string, search: string) {
  const parts = pathname.split('/').filter(Boolean);
  const tab = ['home', 'community'].includes(parts[0]) ? 'garden' : parts[0] === 'matches' ? 'activity' : parts[0] ?? 'matchmaking';
  const section = new URLSearchParams(search).get('section');
  if (tab === 'profile' && section) return { tab, depth: section === 'settings' ? 1 : 2 };
  if (tab === 'matchmaking') return { tab, depth: 0 };
  return { tab, depth: parts.length - 1 };
}
function Logout() {
  const action = useAction(),
    navigate = useNavigate();
  return (
    <main className="auth-screen">
      <Brand />
      <h1>Sign out of Pebble?</h1>
      <ErrorMessage>{action.error}</ErrorMessage>
      <ActionButton
        disabled={action.busy}
        onClick={() => {
          void action.run(async () => {
            try { await signOutLocally(); } catch {
              throw new Error("Could not sign out. Try again.");
            }
            navigate("/login", { replace: true });
          });
        }}
      >
        Sign out
      </ActionButton>
      <Link to="/">Back</Link>
    </main>
  );
}
function NotFound() {
  return (
    <Empty title="This page isn’t here.">
      <Link to="/">Back to Pebble</Link>
    </Empty>
  );
}
export default function App() {
  const { session, ready } = useSession();
  useEffect(() => { if (ready) retainGardenFor(session?.user.id ?? null) }, [ready, session?.user.id]);
  if (!ready)
    return (
      <BootLoading />
    );
  return (
    <SessionQueryProvider scope={session?.user.id ?? "public"}>
      <NativeBridge />
      <PushBridge />
      {DevelopmentNavigator && <Suspense fallback={null}><DevelopmentNavigator /></Suspense>}
      <Routes>
        <Route path="/welcome" element={<Navigate replace to="/" />} />
        {!session && <Route path="/" element={<Navigate replace to="/login" />} />}
        <Route path="/login" element={<Auth />} />
        <Route path="/register" element={<Auth mode="register" />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="/reset-password" element={<AuthCallback />} />
        <Route path="/auth/forgot-password" element={<Auth mode="forgot" />} />
        <Route path="/forgot-password" element={<Auth mode="forgot" />} />
        <Route path="/logout" element={<Logout />} />
        <Route path="/terms" element={<Legal kind="terms" />} />
        <Route path="/privacy" element={<Legal kind="privacy" />} />
        <Route path="/cookies" element={<Legal kind="cookies" />} />
        <Route path="/delete-account" element={<Legal kind="delete-account" />} />
        <Route path="/child-safety" element={<Legal kind="child-safety" />} />
        <Route element={<Private session={session} />}>
          <Route path="/messages/requests" element={<Requests />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route element={<Shell />}>
            {session && <Route index element={<Navigate replace to="/matchmaking" />} />}
            <Route path="/home" element={<Garden />} />
            <Route path="/community" element={<Garden />} />
            <Route path="/matchmaking" element={<Discover />} />
            <Route path="/events" element={<Events />} />
            <Route path="/events/:id" element={<EventDetail renderGroup={(id, available) => <EventGroup id={id} available={available} />} />} />
            <Route path="/messages" element={<Messages />} />
            <Route path="/messages/chat" element={<Messages />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/matches" element={<Activity />} />
            <Route
              path="/downtime-matchmaking"
              element={<Navigate replace to="/settings" />}
            />
            <Route
              path="/complete-profile"
              element={<Navigate replace to="/onboarding" />}
            />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
      </Routes>
    </SessionQueryProvider>
  );
}
