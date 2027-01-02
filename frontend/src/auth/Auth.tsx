import { flags } from '../flags'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { legalPublication } from "../features/public/legal-content";
import { safeReturnTo } from "./returnTo";
import { validPassword } from "./credential-policy";
import {
  authErrorCode,
  followEmailLink,
  googleAvailable,
  requestPasswordReset,
  resendConfirmation,
  resetPassword,
  signIn,
  signInWithGoogle,
  signUp,
} from "./auth-client";
import { useAction } from "../data/request-hooks";
import { ErrorMessage, BusyLabel,  } from '@pebble/ui'
import { useShakeOnError } from '../platform/feedback'

import { PasswordField } from "./PasswordField";

// Keep only non-secret form text during in-app policy navigation. Passwords
// remain component-local and are never written to history or browser storage.
const emailDrafts = new Map<string, string>();

const RESEND_COOLDOWN_SECONDS = 30;

type Sent = { kind: "signup" | "recovery"; email: string };

// Reads a query parameter once, then takes it out of the address bar and the history entry.
function useParamOnce(name: string) {
  const [search, setSearch] = useSearchParams();
  const [value] = useState(() => search.get(name) ?? "");
  useEffect(() => {
    if (!search.has(name)) return;
    const rest = new URLSearchParams(search);
    rest.delete(name);
    setSearch(rest, { replace: true });
  }, [name, search, setSearch]);
  return value;
}

// A mailed link that can no longer be used: its token was used, has expired or belongs to nobody.
const deadLink = (failure: unknown) =>
  ["INVALID_TOKEN", "TOKEN_EXPIRED", "USER_NOT_FOUND"].includes(authErrorCode(failure));

// Why a Google sign-in came back to `/login?error=<code>` without a session.
function googleFailure(code: string) {
  if (!code) return "";
  if (code === "USER_BANNED") return "This account is suspended.";
  if (code === "account_not_linked")
    return "Google could not be connected to your Pebble account. Confirm your email or reset your password, then try again.";
  if (code === "google_cancelled" || code === "access_denied") return "Google sign-in was cancelled.";
  if (code === "INVALID_CODE") return "This Google sign-in has already finished or has expired. Try again.";
  if (code === "network") return "Could not reach Pebble. Check your connection and try again.";
  return "Google sign-in did not finish. Try again.";
}

// Reads `error` from the address, then takes it out. The native app can send the open sign-in
// screen to `/login?error=<code>` again, so each new code replaces the message.
function useGoogleFailure(shown: boolean) {
  const [search, setSearch] = useSearchParams();
  const code = search.get("error");
  const [state, setState] = useState<{ code: string | null; message: string }>({ code: null, message: "" });
  if (code !== state.code) setState({ code, message: code === null ? state.message : shown ? googleFailure(code) : "" });
  useEffect(() => {
    if (code === null) return;
    const rest = new URLSearchParams(search);
    rest.delete("error");
    setSearch(rest, { replace: true });
  }, [code, search, setSearch]);
  return [state.message, (message: string) => setState({ code, message })] as const;
}

function CheckInbox({
  sent,
  returnTo,
  onResend,
  onChangeEmail,
}: {
  sent: Sent;
  returnTo: string;
  onResend: () => Promise<void>;
  onChangeEmail: () => void;
}) {
  const [cooldown, setCooldown] = useState(RESEND_COOLDOWN_SECONDS),
    [resent, setResent] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  const signup = sent.kind === "signup",
    signIn = `/login?${new URLSearchParams({ email: sent.email, returnTo })}`;
  async function resend() {
    setError("");
    setResent(false);
    setCooldown(RESEND_COOLDOWN_SECONDS);
    try {
      await onResend();
      setResent(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not resend the email. Wait a moment and try again.");
    }
  }
  return (
    <div className="auth-inbox">
      <p>
        {signup
          ? "We sent a link to confirm your account to"
          : "If an account exists, we sent a reset link to"}
      </p>
      <p className="auth-inbox-email">{sent.email}</p>
      <ErrorMessage>{error}</ErrorMessage>
      {resent && !error && <p role="status">Sent again. Check your inbox.</p>}
      <button
        type="button"
        className="auth-submit"
        disabled={cooldown > 0}
        onClick={() => void resend()}
      >
        {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend email"}
      </button>
      <div className="auth-recovery-options">
        <button type="button" className="text-link" onClick={onChangeEmail}>
          Use a different email
        </button>
        <Link to={signIn}>Sign in</Link>
      </div>
      {signup && (
        <p className="auth-inbox-hint">
          Already have an account? <Link to={signIn}>Sign in</Link> or{" "}
          <Link to={`/auth/forgot-password?${new URLSearchParams({ email: sent.email, returnTo })}`}>
            reset your password
          </Link>
          .
        </p>
      )}
    </div>
  );
}

export function Auth({
  mode = "login",
  resetToken = "",
}: {
  mode?: "login" | "register" | "forgot" | "reset";
  /** The token of the reset link that opened the "reset" form. */
  resetToken?: string;
}) {
  const action = useAction(),
    navigate = useNavigate(),
    [search] = useSearchParams();
  const [email, setEmail] = useState(() => search.get("email") ?? emailDrafts.get(mode) ?? ""),
    [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState(""),
    [notice, setNotice] = useState(""),
    [sent, setSent] = useState<Sent | null>(null),
    [unconfirmed, setUnconfirmed] = useState(false),
    [google, setGoogle] = useState(false),
    [expired, setExpired] = useState(false),
    [updated, setUpdated] = useState(false);
  const [returned, setReturned] = useGoogleFailure(mode === "login");
  useEffect(() => { emailDrafts.set(mode, email); }, [mode, email]);
  const form = useRef<HTMLFormElement>(null);
  useShakeOnError(form, action.error);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (mode !== "login") return;
    let live = true;
    void googleAvailable().then((offered) => { if (live) setGoogle(offered); }).catch(() => undefined);
    return () => { live = false; };
  }, [mode]);
  const returnTo = safeReturnTo(search.get("returnTo")) ?? "/",
    reset = mode === "reset",
    forgot = mode === "forgot",
    register = mode === "register";
  // Keep the single-use reset form and live resend timer open while reading policies.
  const policyLink = reset || sent
    ? { target: "_blank", rel: "noopener" }
    : { state: { authFrom: forgot ? "/auth/forgot-password" : register ? "/register" : "/login", returnTo } };
  function changeEmail(value: string) {
    if (value === email) return;
    setEmail(value);
    setPassword("");
    setConfirm("");
    setNotice("");
    setUnconfirmed(false);
    setReturned("");
    action.clearError();
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setNotice("");
    setUnconfirmed(false);
    setReturned("");
    await action.run(async () => {
      if (forgot) {
        await requestPasswordReset(email);
        if (alive.current) setSent({ kind: "recovery", email });
        return;
      }
      if (
        !validPassword(password) ||
        ((register || reset) && password !== confirm)
      )
        throw new Error(
          "Use 8–128 characters and make sure the passwords match.",
        );
      if (reset) {
        try {
          await resetPassword(resetToken, password);
        } catch (failure) {
          if (!deadLink(failure)) throw failure;
          if (alive.current) setExpired(true);
          return;
        }
        if (alive.current) {
          setPassword("");
          setConfirm("");
          setUpdated(true);
        }
      } else if (register) {
        await signUp(email, password);
        if (alive.current) {
          setPassword("");
          setConfirm("");
          setSent({ kind: "signup", email });
        }
      } else {
        try {
          await signIn(email, password);
        } catch (failure) {
          if (alive.current && authErrorCode(failure) === "EMAIL_NOT_VERIFIED") setUnconfirmed(true);
          throw failure;
        }
        if (alive.current) navigate(returnTo, { replace: true });
      }
    });
  }
  async function resend() {
    if (!sent) return;
    await (sent.kind === "signup" ? resendConfirmation(sent.email) : requestPasswordReset(sent.email));
  }
  if (reset && (!resetToken || expired)) return <LinkExpired kind="reset" />;
  return (
    <div className="auth-page auth-centered">
    <main className="auth-main">
      <section className="auth-form-section" aria-labelledby="auth-title">
      <div className="auth-form-wrap">
        <div className="auth-centered-logo">
          <img src="/brand/pebble-wordmark.svg" alt="Pebble" width="170" height="76" />
        </div>
        <h1 id="auth-title">
          {sent
            ? "Check your inbox"
            : updated
            ? "Password updated"
            : reset
            ? "Set a new password"
            : forgot
              ? "Forgot your password?"
              : register
                ? "Find your people."
                 : "Welcome to Pebble"}
        </h1>
        {sent ? (
          <CheckInbox
            sent={sent}
            returnTo={returnTo}
            onResend={resend}
            onChangeEmail={() => setSent(null)}
          />
        ) : updated ? (
          <div className="auth-inbox">
            <p role="status">Your password is updated. Sign in with the new one.</p>
            <div className="auth-callback-actions">
              <Link className="auth-submit" to="/login">Sign in</Link>
            </div>
          </div>
        ) : (<>
        {mode === 'login' && <p className="auth-introduction">{flags.compactLogin ? 'Sign in or create an account.' : 'Sign in or create an account to find your people.'}</p>}
        <form ref={form} onSubmit={(event) => void submit(event)}>
          {!reset && (
            <>
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                inputMode="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="you@example.com"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => changeEmail(event.target.value)}
                disabled={action.busy}
              />
            </>
          )}
          {!forgot && (
            <>
              <PasswordField
                  label="Password"
                  id="auth-password"
                  autoComplete={
                    register || reset ? "new-password" : "current-password"
                  }
                  required
                  minLength={8}
                  maxLength={128}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              {(register || reset) && (
                <>
                  <PasswordField
                    label="Confirm password"
                    id="auth-confirm"
                      autoComplete="new-password"
                    required
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                  />
                </>
              )}
            </>
          )}
          <ErrorMessage>{action.error || returned}</ErrorMessage>
          {notice && <p role="status">{notice}</p>}
          {mode === "login" && <div className="auth-recovery-options">
            {unconfirmed && <button
              type="button"
              className="text-link"
              disabled={action.busy}
              onClick={() => {
                void action.run(async () => {
                  await resendConfirmation(email);
                  if (!alive.current) return;
                  setUnconfirmed(false);
                  setNotice("If that address is waiting for confirmation, a new link is on its way.");
                });
              }}
            >
              Send the link again
            </button>}
            <Link
              to={`/auth/forgot-password?${new URLSearchParams({ email, returnTo })}`}
            >
              Forgot password?
            </Link>
          </div>}
           <button className="auth-submit" disabled={action.busy}>
            {action.busy
              ? <BusyLabel busy>Please wait…</BusyLabel>
              : reset
                ? "Update password"
                : forgot
                  ? "Send recovery link"
                  : register
                    ? "Create account"
                    : "Sign in"}
          </button>
        </form>
        {mode === 'login' && <Link className="auth-account-link" to={`/register?${new URLSearchParams({ email, returnTo })}`}>New to Pebble? Create an account</Link>}
        {mode === "login" && google && (
          <>
            <div className="auth-or" aria-hidden="true">or</div>
            <button
              className="auth-google"
              disabled={action.busy}
              onClick={() => {
                setReturned("");
                void action.run(() => signInWithGoogle(returnTo));
              }}
            >
              Continue with Google
            </button>
          </>
        )}
        {(register || forgot) && <Link className="auth-home-link" to={`/login?${new URLSearchParams({ email, returnTo })}`}>Back to sign in</Link>}
        </>)}
        {mode !== "login" && <p className="account-note auth-consent">
          By continuing, you agree to our <Link to="/terms" {...policyLink}>Terms</Link> and{" "}
          <Link to="/privacy" {...policyLink}>Privacy Policy</Link>.
        </p>}
        <footer className="auth-footer">
          <Link to="/privacy" {...policyLink}>Privacy</Link>
          <Link to="/terms" {...policyLink}>Terms</Link>
          <a href={`mailto:${legalPublication.contactEmail}`}>Safety</a>
        </footer>
      </div>
      </section>
    </main>
    </div>
  );
}

/** `/auth/reset?token=`: the page a password-reset mail links to. */
export function ResetPassword() {
  return <Auth mode="reset" resetToken={useParamOnce("token")} />;
}

function LinkScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-screen">
      <img
        className="brand"
        src="/brand/pebble-wordmark.svg"
        alt="Pebble"
        width="150"
        height="66"
      />
      <h1>{title}</h1>
      {children}
    </main>
  );
}

function LinkExpired({ kind }: { kind: "confirm" | "reset" | "email-change" }) {
  return (
    <LinkScreen title="Link expired">
      <p className="auth-callback-copy">This link was already used or has expired.</p>
      <div className="auth-callback-actions">
        <Link className="auth-submit" to="/login">
          Sign in
        </Link>
        {kind === "reset" ? (
          <Link to="/auth/forgot-password">Send a new reset link</Link>
        ) : kind === "confirm" ? (
          <ResendConfirmation />
        ) : (
          <Link to="/profile?section=account">Start again in Settings</Link>
        )}
      </div>
    </LinkScreen>
  );
}

// Mail scanners open the links they find, so a link page waits for this button before it calls the API.
function LinkAction({ label, action, run }: { label: string; action: ReturnType<typeof useAction>; run: () => Promise<void> }) {
  return (
    <>
      <ErrorMessage>{action.error}</ErrorMessage>
      <div className="auth-callback-actions">
        <button type="button" className="auth-submit" disabled={action.busy} onClick={() => void action.run(run)}>
          {action.busy ? <BusyLabel busy>Please wait…</BusyLabel> : label}
        </button>
      </div>
    </>
  );
}

/** `/auth/confirm?token=`: the page a confirmation mail links to. */
export function ConfirmEmail() {
  const token = useParamOnce("token"),
    action = useAction(),
    navigate = useNavigate(),
    [outcome, setOutcome] = useState<"waiting" | "confirmed" | "expired">(token ? "waiting" : "expired");
  if (outcome === "expired") return <LinkExpired kind="confirm" />;
  if (outcome === "confirmed")
    return (
      <LinkScreen title="Email confirmed">
        <p className="auth-callback-copy" role="status">Your email is confirmed. Sign in to continue.</p>
        <div className="auth-callback-actions">
          <Link className="auth-submit" to="/login">
            Sign in
          </Link>
        </div>
      </LinkScreen>
    );
  return (
    <LinkScreen title="Confirm your email">
      <p className="auth-callback-copy">One more step: confirm that this address is yours to open your Pebble account.</p>
      <LinkAction
        label="Confirm email"
        action={action}
        run={async () => {
          try {
            // The first use of the link signs in. Used again, it confirms nothing new and starts no session.
            if (await followEmailLink(token)) navigate("/", { replace: true });
            else setOutcome("confirmed");
          } catch (failure) {
            if (!deadLink(failure)) throw failure;
            setOutcome("expired");
          }
        }}
      />
    </LinkScreen>
  );
}

/** `/auth/email-change?token=&step=current|new`: the page both mails of an email change link to. */
export function ConfirmEmailChange() {
  const [search] = useSearchParams(),
    step = search.get("step"),
    token = useParamOnce("token"),
    action = useAction(),
    [outcome, setOutcome] = useState<"waiting" | "done" | "expired">(
      token && (step === "current" || step === "new") ? "waiting" : "expired",
    );
  if (outcome === "expired") return <LinkExpired kind="email-change" />;
  if (outcome === "done")
    return step === "current" ? (
      <LinkScreen title="Check your new inbox">
        <p className="auth-callback-copy" role="status">We sent a link to your new address. Open it there to finish the change.</p>
        <Link to="/">Back to Pebble</Link>
      </LinkScreen>
    ) : (
      <LinkScreen title="Email changed">
        <p className="auth-callback-copy" role="status">This is now your Pebble email. Use it the next time you sign in.</p>
        <Link to="/">Back to Pebble</Link>
      </LinkScreen>
    );
  return (
    <LinkScreen title="Confirm your email change">
      <p className="auth-callback-copy">
        {step === "current"
          ? "Approve the change from your current address. We then send a link to the new one."
          : "Confirm that this address is yours to make it your Pebble email."}
      </p>
      <LinkAction
        label="Confirm email change"
        action={action}
        run={async () => {
          try {
            await followEmailLink(token);
            setOutcome("done");
          } catch (failure) {
            if (!deadLink(failure)) throw failure;
            setOutcome("expired");
          }
        }}
      />
    </LinkScreen>
  );
}

function ResendConfirmation() {
  const action = useAction(),
    [email, setEmail] = useState(""),
    [sent, setSent] = useState(false);
  if (sent)
    return <p role="status">If that address is waiting for confirmation, a new link is on its way.</p>;
  return (
    <form
      className="auth-callback-resend"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await resendConfirmation(email);
          setSent(true);
        });
      }}
    >
      <label htmlFor="callback-email">Need a new confirmation link?</label>
      <input
        id="callback-email"
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="you@example.com"
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        disabled={action.busy}
      />
      <ErrorMessage>{action.error}</ErrorMessage>
      <button className="btn" disabled={action.busy}>
        {action.busy ? <BusyLabel busy>Please wait…</BusyLabel> : "Resend confirmation"}
      </button>
    </form>
  );
}
