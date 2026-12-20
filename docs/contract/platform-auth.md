# Contract: platform, auth, realtime, push, file storage

Scope: the behaviour the TypeScript + plain-Postgres rewrite must reproduce so the React/Capacitor
frontend keeps working. The code on branch `rebuild` is the authority; docs are cited only when code agrees.
Paths are repo-relative. `file:N` means line N.

Notation: **MUST** = frontend or test depends on it. **SHOULD** = current behaviour, not directly relied on.

---

## 0. Architecture today (what is being replaced)

| Piece | Today | Evidence |
|---|---|---|
| Browser → auth | `@supabase/supabase-js` 2.116 talks straight to Supabase Auth (GoTrue) with the publishable key | `src/supabase.ts:12-14`, `package.json:39` |
| Browser → data | Only via Express `/api/*`; no `supabase.from()`/`.rpc()` in `src` | grep; `docs/api-routes-and-security.md:39` |
| Browser → realtime | supabase-js Realtime WebSocket, one private broadcast channel | `src/features/messaging/useMessagingRealtime.ts:62` |
| API → auth check | `supabase.auth.getUser(token)` = HTTP `GET /auth/v1/user` on GoTrue for **every** request (no local JWT verification) | `api/matchmaking.ts:140-143`, `api/push.ts:15-20`, `api/account.ts:28`, `api/usage.ts:106` |
| API → DB as the user | The user's JWT is forwarded to PostgREST (`/rest/v1/rpc/<fn>`); SQL runs as role `authenticated` with `request.jwt.claims` set; SQL reads `auth.uid()` | `api/matchmaking.ts:145-146` |
| API → DB as server | Service-role key → PostgREST as role `service_role` | `api/index.ts:49-51`, `api/matchmaking.ts:72-74` |
| Storage | **Supabase Storage is not used.** Photos are `bytea` in Postgres (`photo_private.*`) | no `storage.*` in migrations/src/api |
| Edge runtime | `supabase/functions/*` (Deno) for ingestion/embeddings, called from `pg_cron`/`pg_net`/`http` | `supabase/migrations/20261016130000_hosted_services.sql` |
| Hosting | Firebase Hosting rewrites `/api/**` to Cloud Run `pebble-api` (us-east4), max 2 instances, concurrency 40, timeout 55 s, 512 MiB | `firebase.json`, `scripts/deploy-api.sh:28-37` |

**Key rewrite implication:** ~100 SQL functions call `auth.uid()`, 7 call `auth.role()`, 1 calls `auth.jwt()`
(§7.4). Cheapest compatible path: keep schema `auth` with shims (`auth.uid()`, `auth.role()`, `auth.jwt()`) and,
for each user-scoped RPC, run `begin; set local role authenticated; select set_config('request.jwt.claims', <json>, true); select public.<rpc>(...); commit;`.
The repo already has such a shim for offline SQL tests: `tests/integration/offline/run-matching-sql.py:55-58`.

---

## 1. HTTP conventions

### 1.1 Base, process, health

| Item | Value | Source |
|---|---|---|
| Base path | `/api` (same origin on web; `VITE_API_BASE_URL` prefix on Android) | `src/platform/native.ts:12-15` |
| Listen | `0.0.0.0:$PORT`, default 3001 (Cloud Run sets 8080) | `api/server.ts:4`, `api/env.ts:15` |
| Shutdown | SIGINT/SIGTERM → `server.close()` → exit 0 | `api/server.ts:8-13` |
| `trust proxy` | `1` (one hop) → `req.ip` = last X-Forwarded-For entry | `api/index.ts:25` |
| `GET /api/health` | `200 {"status":"ok","run"?:string}` (`run` = `PEBBLE_RUN_ID` env). No auth, no rate limit | `api/index.ts:96-98`, `shared/schemas.ts:11-14` |
| `GET /api/hello?name=` | `200 {"message":"Hello <name>!"}` or `"Hello world!"`; `name` 1–100 chars trimmed; invalid → `400 {"error":"Invalid request."}` | `api/index.ts:100-109` |
| Request ID / access log | **None.** Only ad-hoc `console.error/info` (push, account deletion, event picks). No request-id header | grep |
| Security headers | API sets none globally (no helmet). Firebase adds `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` | `firebase.json` |
| Cookies | None set or read | `docs/api-routes-and-security.md` §6 |

### 1.2 CORS (`cors` package)

- Allowed origins: `https://localhost`, `capacitor://localhost`, plus comma list `CORS_ORIGINS`; requests **without** `Origin` allowed (`api/index.ts:32-34`).
- Disallowed origin → no ACAO header (not an error status).
- `allowedHeaders`: `Authorization`, `Content-Type`, `X-Pebble-Onboarding` (`api/index.ts:35`, `shared/account.ts:6`).
- `maxAge: 600`; credentials not enabled; methods = cors default (`GET,HEAD,PUT,PATCH,POST,DELETE`).
- Android build has `CapacitorHttp.enabled: true` (`capacitor.config.ts`), so native `fetch` mostly bypasses WebView CORS; keep the list anyway.

### 1.3 Caching

| Scope | Header | Source |
|---|---|---|
| Every `/api/*` response (default) | `Cache-Control: private, no-store` | `api/index.ts:27-30` |
| Most routers re-set | `no-store` | e.g. `api/auth.ts:14`, `api/matchmaking.ts:252`, `api/push.ts:23` |
| `/api/dining` | `private, no-store` | `api/dining.ts:14` |
| `GET /api/usage/admin/photo/:id` | `private, max-age=300` + `Content-Type: image/jpeg` + `nosniff` | `api/usage.ts:190` |
| Profile-photo router | `no-store` + `X-Content-Type-Options: nosniff` | `api/profile-photo.ts:57` |
| Firebase for `/api/**` | `private, no-store` | `firebase.json` |

(Docs claim events are cached 60 s; current code does not set that — §8.)

### 1.4 Body parsing and limits

| Parser | Where | Limit / behaviour |
|---|---|---|
| `express.json()` | global | default 100 kB, only `application/json` (`api/index.ts:39`) |
| `express.raw({type:[image/jpeg,image/png,image/webp], limit:'5mb'})` | profile-photo `PUT /` and `PUT /gallery` | `api/profile-photo.ts:87` |
| Malformed/oversized JSON on `/api/matchmaking`, `/api/connections`, `/api/conversations` | `400 {"code":"invalid","error":"Invalid matching request body."}` + `no-store` | `api/matching-body-errors.ts:5-12`, `api/index.ts:87-89` |
| Malformed JSON elsewhere (`/api/auth`, `/api/push`, `/api/account`, `/api/usage`, ...) | Express 5 default error handler → **HTML** 400 | no handler |
| Unknown route | Express default **HTML** 404 `Cannot <METHOD> <path>` | — |
| Photo body > 5 MB | `413 {"error":"Choose a photo up to 5 MB."}` | `api/profile-photo.ts:184` |

### 1.5 Bearer token parsing (differs per router; keep each)

| Router | Regex | Max length | Verifier | Anonymous user | Verifier outage |
|---|---|---|---|---|---|
| matchmaking, connections, conversations, event-picks | `/^Bearer (\S+)$/i` (exactly one space) | 8192 | `transport.verify` (GoTrue `getUser`, service key) | 401 | `503` (`Verification unavailable` → handler) |
| garden, dining | `/^Bearer (\S{1,8192})$/i` | 8192 | `transport.verify` | 401 | falls to router error handler (503) |
| push, account, usage | `/^Bearer\s+(\S+)$/i` | none | service client `auth.getUser` | **accepted** (no `is_anonymous` check) | push/account: 401; usage: `503 "Could not verify your session. Try again."` |

`transport.verify` (`api/matchmaking.ts:140-143`): GoTrue error with status ≥500 or no status → throw (→503); other error → `null` (→401); also rejects `user.is_anonymous === true` and non-UUID `id`.
GoTrue `getUser` also rejects tokens whose `session_id` was revoked by sign-out, so **logout invalidates API access immediately** even before `exp` — preserve (session table lookup, §2.9).

Usage router memoises token→userId for 60 s, max 5000 entries, for `heartbeat`/`profile-open` only (`api/usage.ts:64-78`).

### 1.6 Error envelopes (frontend reads `error` string; some clients also read `code`)

| Envelope | Routes | Source |
|---|---|---|
| `{ "error": string }` | auth, push, account, usage, garden, dining, event-picks, connections, conversations, profile-photo, search-locations, matching-schedule | e.g. `api/social.ts:110-113` |
| `{ "code": "auth"\|"unavailable"\|"invalid"\|"provider"\|"malformed", "error": string }` | `/api/matchmaking/*` core | `api/matchmaking.ts:421-425` |
| `{ "error", "code"? }` | dating-live etc. (other agents) | `api/dating-live.ts:81` |
| Empty `204` | `POST/DELETE /api/push/devices`, `DELETE /api/account`, usage beacons | |

Generic client: `authorizedRequest` treats `204` as `null`, reads `data.error` on non-2xx else `"This service is unavailable. Try again."` (`src/auth/authorizedRequest.ts:30-34`).

DB error-code → HTTP mapping that depends on auth (preserve when replacing PostgREST):

| DB/PostgREST code | Meaning | matchmaking | social | garden | photo |
|---|---|---|---|---|---|
| `PGRST301/302/303` | JWT invalid/expired (PostgREST) | 401 `auth` "Your session has expired. Sign in again." | 401 "Sign in again to continue." | — | — |
| `28000` | `safety_private.actor()` no/anon user | 401 | 401 | 403 | 401 |
| `42501` | permission denied | 503 provider | 403 | 403 | 404 |
| `PGRST202`/`42883` | function missing | 503 `unavailable` | 503 | 503 | 503 |

Sources: `api/matchmaking.ts:229-242`, `api/social.ts:15-29`, `api/garden.ts:24-31`, `api/profile-photo.ts:44-54`.
A rewrite without PostgREST must map an expired/invalid JWT to the same 401s.

### 1.7 Rate limits (all in-process memory, per instance, reset on deploy)

`express-rate-limit` v8, `standardHeaders: true` (draft-6 `RateLimit-*` headers), `legacyHeaders: false`, key = `req.ip` unless noted. 429 body is the `message` object.

| Route | Window | Max | Key | 429 body | Source |
|---|---|---|---|---|---|
| `/api/events/*` except `GET /:uuid` | 15 min | 100 | IP | `{"error":"Too many requests from this IP, please try again later."}` | `api/index.ts:41-47,58-61` |
| `GET /api/events/:uuid` | 15 min | 600 | IP | same | `api/index.ts:54-57` |
| `/api/auth/*` (custom, not express-rate-limit) | fixed 10 min window, all keys cleared at rollover | 10 per `socket.remoteAddress` (or `QA_AUTH_EMAIL_REQUESTS_PER_WINDOW` 1–300), **1000 total** | raw socket address (ignores X-Forwarded-For) | `{"error":"Too many attempts. Please wait a few minutes and try again."}` + `Retry-After: <s>`; counts invalid requests too | `api/auth.ts:11-22` |
| `/api/account` | 60 min | 5 | IP | `{"error":"Too many attempts. Try again later."}` | `api/account.ts:14-20` |
| `/api/push/*` | 15 min | 60 | IP | `{"error":"Too many requests. Try again later."}` | `api/push.ts:13` |
| `/api/event-picks` | 15 min | 120 | IP | same | `api/index.ts:91` |
| `/api/garden` | 1 min | 120 | IP | `{"error":"Please wait a moment before another Garden action."}` | `api/garden.ts:8` |
| `/api/dining` | 1 min | 120 | IP | `{"error":"Please wait a moment before refreshing menus."}` | `api/dining.ts:12` |
| `POST /api/conversations/:id/typing` | 1 min | 120 | verified userId | express-rate-limit default (**plain text** "Too many requests, please try again later.") | `api/social.ts:75-77` |
| `POST /api/usage/heartbeat` | 1 min | 12 | userId | `{"error":"Too many requests. Slow down."}` | `api/usage.ts:132` |
| `POST /api/usage/profile-open` | 60 min | 300 | userId | same | `api/usage.ts:140` |
| `GET /api/usage/summary` | 1 min | 60 | IP | `{"error":"Too many requests."}` | `api/usage.ts:155` |
| `GET /api/usage/me`, `/admin/users` | 1 min | 60 | userId | `{"error":"Too many requests. Slow down."}` | `api/usage.ts:163,177` |
| `GET /api/usage/admin/photo/:id` | 1 min | 600 | userId | same | `api/usage.ts:181` |
| Map search (`/api/matchmaking/search-locations`) | 1 min / UTC day | 60 per user (≤10 000 users tracked); `GOOGLE_MAPS_REQUESTS_PER_DAY` (default 2000; prod 200) process-wide | userId | `{"error":...}` 429 | `api/search-locations.ts:28-43` |
| Photo upload concurrency | — | 2 concurrent uploads, 2 sharp workers, 32 queued reads (5 s wait) | process | 503 "Photo uploads are busy..." / "Photo processing is busy..." | `api/profile-photo.ts:8-27,81-86` |

DB-enforced (persist; other agents own details): `MSG11` 30 msgs/min, `CON04` connection-request allowance, `PH429` photos (5/h, 20/24 h uploads, 40 moves/h — `supabase/migrations/20261116030100_profile_photo_gallery.sql:96-108`), `GR429`, `LC429`, `SR429`.

Supabase Auth limits that the replacement must provide itself (`supabase/config.toml` `[auth.rate_limit]`, local values; hosted values are dashboard-set and unknown): email sends 2/h, sign-in+sign-up 30 per 5 min per IP, token refresh 150 per 5 min per IP, OTP/link verifications 30 per 5 min per IP; `[auth.email] max_frequency = "1s"` between confirmation/reset emails.

---

## 2. Auth

### 2.1 Configuration to reproduce (`supabase/config.toml` `[auth]`)

| Setting | Value | Line |
|---|---|---|
| `site_url` | `http://127.0.0.1:3000` (hosted: deployed origin) | 158 |
| `additional_redirect_urls` | localhost/127.0.0.1 ports 3000/3002/3004/3006/3194 `/auth/callback**`, `/reset-password`, `/settings`, `/login`, `com.cse416.meetpeople://app/**`, `http://127.0.0.1:*/**`, `http://localhost:*/**` | 162 |
| `jwt_expiry` | 3600 s | 164 |
| Refresh token rotation | on; reuse interval 10 s | 170-173 |
| `enable_signup` | true; anonymous sign-ins **false**; manual linking false | 175-179 |
| Password | min 8; no character classes. UI enforces 8–128 (`src/auth/credential-policy.ts:10`) | 181-184 |
| Email confirmations | **required** (`enable_confirmations = true`) | 225 |
| `double_confirm_changes` | true (email change confirmed on old **and** new address) | 223 |
| `secure_password_change` | true (password change needs recent sign-in or reauth nonce) | 227 |
| Email OTP | length 6, expiry 3600 s | 231-233 |
| MFA | TOTP/phone disabled → `aal` always `aal1`; nobody reads it | 296-308 |
| SMS, Apple, Web3, third-party | disabled | |
| Google | enabled; `GOOGLE_CLIENT_ID/SECRET`; local callback `http://127.0.0.1:54321/auth/v1/callback` | 337-342 |
| Email templates | **Not customised in repo** (all template blocks commented out) → GoTrue defaults (link → `/auth/v1/verify?token=…&type=…&redirect_to=…`). Hosted dashboard templates unknown (§8) | 236-255 |
| SMTP | local Inbucket/Mailpit (`[local_smtp]` port 54324); hosted SMTP unknown | 104-107 |

### 2.2 Client configuration the frontend assumes

- `createClient(VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY)`; `null` when either env missing → every auth UI shows "Sign-in is unavailable" (`src/supabase.ts:12-14`, `src/env.ts:5-10`).
- `detectSessionInUrl: false` **only** when the current path (decoded, lowercased, trailing slash stripped) is `/auth/callback` or `/reset-password`; SDK default (auto-consume `#access_token`/`?code`) elsewhere (`src/supabase.ts:7-13`; test `tests/unit/supabase-callback-init.test.ts`).
- SDK defaults in force: `flowType: 'implicit'` (auth-js 2.116 default), `persistSession` to `localStorage` key `sb-<project-ref>-auth-token`, `autoRefreshToken` (30 s tick, refresh when < 90 s to expiry).
- Session consumers re-render on every `onAuthStateChange` (including `TOKEN_REFRESHED`) and pass `session.access_token` down as a prop (`src/auth/useSession.ts:11-14`, `src/ui/session.tsx:49`). `authorizedRequest` calls `getSession()` per request (`src/auth/authorizedRequest.ts:17`).

**Session fields the frontend reads** (grep): `access_token` (62×), `user.id` (59×), `user.email` (`src/ui/Settings.tsx:146`, `src/ui/Profile.tsx:362`), `user.identities[].provider` (`src/ui/Settings.tsx:136-139`), `refresh_token` (dev login only), `user.is_anonymous` (dev login check `src/auth/developmentLogin.ts:18`). Nothing reads `user_metadata`, `app_metadata`, `aal`, `expires_at`.

### 2.3 Flows (frontend call sites)

All errors below are swallowed into fixed UI strings unless a code is listed under "branches on".

| # | Flow | Call site | Inputs | Frontend reads | Branches on / UI message |
|---|---|---|---|---|---|
| 1 | Password sign-up | `src/ui/Auth.tsx:170-184` `signUp({email,password,options:{emailRedirectTo}})` | email, password (UI: 8–128, confirm match) | `error`; `data.session` (truthy → navigate to `returnTo`; null → "Check your inbox") | any error → "Could not create your account. Check your email and password, or try signing in." |
| 2 | Resend confirmation | `Auth.tsx:202-206`, `Auth.tsx:520-527` `resend({type:'signup',email,options:{emailRedirectTo}})` | email | `error` | UI cooldown 30 s (`Auth.tsx:23`) |
| 3 | Email confirmation landing | `/auth/callback?returnTo=…` → `AuthCallback` (`Auth.tsx:395-449`) | URL grant (§2.4) | session, then `getUser()` id must equal session user id | failure → "Link expired" page; `error_code` `otp_expired`/`access_denied` select copy (`Auth.tsx:464`) |
| 4 | Password sign-in | `Auth.tsx:186-194`; admin dashboard `src/web/Dashboard.tsx:133`; Android dev `src/auth/androidDevLogin.ts:22` | email, password | `error` | UI generic. androidDevLogin branches on `error.code === 'invalid_credentials'` and `error.name === 'AuthRetryableFetchError'`/`status 0` (`androidDevLogin.ts:28-30`) |
| 5 | Magic link (email OTP link) | `Auth.tsx:301-310` `signInWithOtp({email,options:{shouldCreateUser:false,emailRedirectTo}})` | email | `error` | "Could not send a sign-in link." / success "Check your inbox for your sign-in link." No 6-digit code entry UI |
| 6 | Google OAuth (web **and** Capacitor — same code) | `Auth.tsx:343-349` `signInWithOAuth({provider:'google',options:{redirectTo:authCallbackUrl(returnTo)}})` | — | `error` only; SDK navigates `window.location` to `/auth/v1/authorize?provider=google&redirect_to=…` | "Google sign-in is unavailable." Returns to `/auth/callback#access_token=…&refresh_token=…` (implicit). See §8 for Android |
| 7 | Forgot password | `Auth.tsx:142-147`, resend `Auth.tsx:207-209` `resetPasswordForEmail(email,{redirectTo:authCallbackUrl(returnTo,true)})` | email | `error` | "Could not send recovery email. Wait and try again."; UI always says "If an account exists…" |
| 8 | Recovery landing + set password | callback with `flow=recovery` or `type=recovery` or path `/reset-password` → renders `<Auth mode="reset">` → `updateUser({password})` (`Auth.tsx:158-167`) | new password | `error` | "Could not update your password. Request a new recovery link and try again." |
| 9 | Change email | `src/ui/Settings.tsx:152-155` `updateUser({email},{emailRedirectTo:authCallbackUrl('/settings')})` | new email | `error` | Notice: "Check your old and new inboxes…". First confirmation lands as `?message=…` → callback "information" state ("Check both inboxes…", `Auth.tsx:483`) |
| 10 | Change password | `Settings.tsx:193-210` `updateUser({password, nonce?})` | password, optional nonce | `error.code` | **Branches on** `reauthentication_needed` / `reauthentication_not_valid` → show code field |
| 11 | Reauthenticate (send nonce) | `Settings.tsx:249` `reauthenticate()` | — | `error` | emails a 6-digit nonce |
| 12 | Sign out | `src/auth/signOut.ts:19` (after best-effort push unregister ≤3 s), `src/ui/session.tsx:22,64`, `src/web/Dashboard.tsx:107`, `src/features/account/DeleteAccountPanel.tsx:26` — all `signOut({scope:'local'})` | — | `error` (signOut.ts throws) | revokes only this session server-side; emits `SIGNED_OUT` to all `useSession` subscribers (`src/auth/useLogout.ts:27`) |
| 13 | Session restore/refresh | implicit in SDK (`onAuthStateChange` `INITIAL_SESSION`, `TOKEN_REFRESHED`) | refresh_token | new session | — |
| 14 | Dev sign-in (Vite dev only) | `src/auth/developmentLogin.ts:11-18`: `POST /__dev/login` (Vite plugin `dev/development-login.ts`) returns `{session:{access_token,refresh_token,expires_in≤86400,token_type:'bearer',user:{id}}}` → `setSession` → `getUser` | — | — | not in prod builds (`tests/unit/quick-login-production-build.test.ts`) |
| 15 | Delete account | `src/features/account/account-deletion-client.ts:6` → `DELETE /api/account` (§2.7), then local sign-out | `{confirm:'DELETE'}` | 204 | |
| 16 | `auth_email_exists` | `POST /api/auth/email` (§2.6) | `{email}` | `{exists}` | **Not called by the current frontend** (`tests/browser/login-layout.spec.ts:37` asserts 0 calls); used by `tests/integration/hosted/test-hosted.mjs:46` |

Unused helper: `credentialError()` (`src/auth/credential-policy.ts:11-17`) maps `weak_password`, `same_password`, `over_request_rate_limit`, `over_email_send_rate_limit`, `reauthentication_not_valid` — dead code today.

Supabase semantics the frontend implicitly relies on (replicate):
- `signUp` for an already-registered email returns **no error, no session** (anti-enumeration) → UI shows "Check your inbox". With confirmations on, `data.session` is always null for new users.
- `signInWithPassword` for unconfirmed email fails (`email_not_confirmed`); UI message mentions verifying email.
- `resetPasswordForEmail`/`resend` succeed for unknown emails.
- `signInWithOtp` with `shouldCreateUser:false` **errors** for unknown emails (GoTrue `otp_disabled`, 422) → UI shows failure (an enumeration leak; keep or fix consciously).
- `secure_password_change`: password update without nonce fails `reauthentication_needed` unless the session was created recently (GoTrue: within 24 h); a recovery session is always fresh.
- Email change requires both links (double confirm). First link redirect carries `?message=Confirmation+link+accepted...`; second carries a session grant with `type=email_change`.

### 2.4 Redirect URLs and callback grammar

- Builder: `authCallbackUrl(returnTo='/settings', recovery=false)` → `/auth/callback?returnTo=<safe path>[&flow=recovery]`, prefixed with `window.location.origin` on web or `com.cse416.meetpeople://app` on native (`src/auth/credential-policy.ts:3-8`, `src/platform/native.ts:6,19-21`). Sandbox Android scheme `com.cse416.meetpeople.dev` (`VITE_APP_SCHEME`; `docs/ANDROID-RELEASE.md:29-30`). Allow-list must permit arbitrary `returnTo` query strings.
- `safeReturnTo` rejects non-relative, `//`, `\`, control chars, `/auth/*`, `/login`, `/register`, `/complete-profile`, `/onboarding`, `/forgot-password`, `/reset-password` (`src/auth/returnTo.ts:3-21`).
- Callback routes: `/auth/callback` and `/reset-password` both render `AuthCallback` (`src/mobile/App.tsx:204-205`). The callback immediately `history.replaceState` to `/auth/callback` (scrub) before exchanging (`Auth.tsx:405`).
- Accepted grants (`src/auth/callback-grant.ts:8-39`), exactly one kind, each key once, no whitespace/control chars, ≤16384 chars:

| Kind | Where | Keys | SDK call |
|---|---|---|---|
| PKCE code | query | `code` | `exchangeCodeForSession(code)` |
| OTP token hash | query | `token_hash`, `type` ∈ `email,email_change,recovery,signup,magiclink` | `verifyOtp({token_hash,type})` |
| Implicit session | **hash** | `access_token`, `refresh_token`, optional `type` (others like `expires_in`, `token_type`, `provider_token` tolerated) | `setSession({access_token,refresh_token})` |
| Information | query | `message` only (no grant; `type` absent or `email_change`) | none |

  Rejected: any `error`, `error_code`, `error_description`, `token` key; `code`/`token_hash` in hash; tokens in query. Recovery = `flow=recovery` query or `type=recovery`.
- Failure detection reads `error_code` from query **or** hash (`Auth.tsx:494-505`) — GoTrue puts `#error=access_denied&error_code=otp_expired&error_description=…` on expired links.
- **Current production format is implicit (hash tokens)** because flowType is implicit and templates are default. A new backend may emit any one of the three grant shapes; simplest drop-in: `?token_hash=…&type=…` (verify server-side on POST) or `?code=…`.
- Native deep links (`src/platform/NativeBridge.tsx:44-58`): accepts only `<APP_SCHEME>://app<path>` with path in `/login,/register,/auth/callback,/reset-password,/forgot-password,/auth/forgot-password`; if it has `code`, `token_hash`, any hash, or is `/reset-password` → router navigates to `/auth/callback` (adds `flow=recovery` for `/reset-password`), preserving query+hash. Handles cold start via `App.getLaunchUrl()` (`:87`). Android manifest intent filter `scheme=${appScheme} host=app` (`android/app/src/main/AndroidManifest.xml:28-33`).

### 2.5 Tokens / JWT claims

| Consumer | Claims read |
|---|---|
| API (Express) | **None directly.** It never decodes the JWT; it asks GoTrue `/auth/v1/user` and reads `user.id`, `user.is_anonymous` (`api/matchmaking.ts:140-143`). |
| PostgREST | `role` (switches DB role to `authenticated`/`service_role`/`anon`), signature, `exp` (→ `PGRST301/303`) |
| SQL | `sub` via `auth.uid()` (~100 uses), `role` via `auth.role()` (7 uses: `= 'service_role'` gates, e.g. `supabase/migrations/20261028000100_dating_rules.sql:79`, `20261028000300_active_friends.sql:223,281,593,617`, `20261028000200_friends_discovery.sql:83`, `20261128000000_conversation_event_picks.sql:77`), `is_anonymous` via `auth.jwt()` (`20261105000000_garden_economy.sql:46`). `request.jwt.claim.sub`/`request.jwt.claims` are also **written** by `event_group_queue.sql:395-419` to impersonate an anchor user temporarily. |
| Realtime | `sub` via `auth.uid()` in RLS on `realtime.messages` |
| Frontend | none (uses session object, §2.2) |

Supabase access-token shape (for compatibility if anything is kept): `{sub, aud:'authenticated', role:'authenticated', email, phone, app_metadata:{provider,providers}, user_metadata, aal:'aal1', amr, session_id, is_anonymous:false, iat, exp, iss}`.
Service role: a JWT/secret key with `role:'service_role'`. `SUPABASE_PUBLISHABLE_KEY` must be `sb_publishable_*` or a JWT whose payload `role` is `anon` (`api/env.ts:3-10`).

`auth.uid()` must equal Supabase's: `coalesce(current_setting('request.jwt.claim.sub',true), current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid`.

`safety_private.actor()` (`supabase/migrations/20261027000000_product_prerequisites.sql:2112-2115`): raises `28000` unless `auth.uid()` exists in `auth.users` with `is_anonymous = false`.

### 2.6 `POST /api/auth/email` (`api/auth.ts`)

Middleware (all requests): sets `Cache-Control: no-store`; rate limit (§1.7); then **403** `{"error":"Please continue from the Pebble sign-in page."}` if `Sec-Fetch-Site: cross-site` and `Origin` is not exactly `https://localhost` or `capacitor://localhost`, **or** `Content-Type` is not JSON (`:26-29`).
Handler: body strict `{email}` trimmed ≤254 valid email else `400 {"error":"Enter a valid email address."}`; no DB → `503 {"error":"Email sign-in is temporarily unavailable. Please try again."}`; calls `auth_email_exists(lower(email))` with 8 s timeout; non-boolean/error → same 503; success `200 {"exists": boolean}` (`:32-41`).
SQL (`supabase/migrations/20261016120000_auth_email_lookup.sql`): `exists(select 1 from auth.users where email = lower(trim(email_in)) and deleted_at is null and is_anonymous = false and is_sso_user = false)`; service_role only.
Tests: `tests/unit/auth-api.test.ts` (strict body, cross-site, native origins, X-Forwarded-For cannot bypass limit, `Retry-After`, QA limit 1–300 validation).

### 2.7 `DELETE /api/account` (`api/account.ts`)

Order: rate limit (5/h/IP) → no client `503 {"error":"Account deletion is not available right now."}` → no bearer `401 "Sign in to delete your account."` → body not strictly `{confirm:"DELETE"}` `400 "Type DELETE to confirm."` → `getUser` fail `401 "Sign in again to delete your account."` → `auth.admin.deleteUser(id)` (hard delete) fail `502 "Account deletion could not be confirmed. Check whether you can still sign in, or email support before trying again."` → `204`.
Effect: deleting the `auth.users` row cascades to all app data via ~37 `references auth.users(id) on delete cascade` FKs (a few `set null`: `event_group_private` owner `20261009060000_event_group_queue.sql:66`, `active_friends_private.messages.sender_id` `20261028000300_active_friends.sql:79`). Tests: `tests/unit/api-account.test.ts`.

### 2.8 Account-creation side effects

- **No trigger on `auth.users`** (no `handle_new_user`; grep of all `create trigger`). Profile/account rows are created lazily by user RPCs (`insert into public.profiles` in `save_*` functions: `20261018160000_account_profile_identity.sql:240`). The app gate calls `GET /api/matchmaking/account` and routes to `/onboarding` when the profile is incomplete (`src/ui/session.tsx:42-81`).
- SQL that reads `auth.users` columns besides `id`: `is_anonymous` (actor/discoverable/eligibility, many), `email_confirmed_at` (Garden requires confirmed: `20261105000000_garden_economy.sql:47`), `created_at` (social rewards need account ≥7 days: `20261105010000_garden_social_rewards.sql:29-30,61-62`), `email`, `deleted_at`, `is_sso_user` (email lookup), `banned_until` (test stand-in only). Ops scripts read `raw_app_meta_data` markers `pebble_development`, `pebble_demo_seed`, `pebble_local_group_worker` (`scripts/seed-local-messages.ts:16`, `scripts/demo-seed/*`).
- Many functions take `for share` row locks on `auth.users` (`perform 1 from auth.users u where u.id in(...) for share`, e.g. `20261028000100_dating_rules.sql:126`) — the users table must stay lockable from SQL in the same DB.

### 2.9 Minimal auth service a rewrite must expose (derived)

Endpoints needed to back the swapped client (names free; semantics fixed):
sign-up (+confirmation email), resend confirmation, password sign-in, magic-link send (existing users only), verify link/token → session, Google authorize + callback → session, recover (email), update user (password with optional nonce + recent-login rule; email with double confirm), reauthenticate (email 6-digit nonce), refresh (rotation, 10 s reuse window), logout (revoke current session; access tokens of that session must then fail verification), get-user (`id,email,is_anonymous,identities[].provider`), admin create/delete user (dev provisioning `dev/provision-development-account.ts:27-41`, `scripts/create-android-dev-user.mjs`, tests). Access-token TTL 3600 s.
Machine users: the event-group worker signs in with email+password (password ≥24 chars) from `EVENT_GROUP_WORKER_CREDENTIALS_JSON` and calls RPCs with its JWT; authorization is `event_group_private.workers.actor_id` (`api/event-worker-auth.ts:10-27`, `20261009060000_event_group_queue.sql:100-105`).

### 2.10 Minimal frontend swap surface

Replace `src/supabase.ts` with an object exposing the subset below (or adapt call sites):
`auth.getSession`, `auth.onAuthStateChange` (callback `(event, session)`, returns `{data:{subscription:{unsubscribe}}}`; must fire initial + refresh + sign-out), `auth.getUser`, `auth.signUp`, `auth.signInWithPassword`, `auth.signInWithOtp`, `auth.signInWithOAuth`, `auth.resend`, `auth.resetPasswordForEmail`, `auth.updateUser`, `auth.reauthenticate`, `auth.signOut`, `auth.exchangeCodeForSession`/`verifyOtp`/`setSession` (callback), plus `channel()/removeChannel()` (realtime, §3).
Files touching it: `src/supabase.ts`, `src/ui/Auth.tsx`, `src/ui/Settings.tsx`, `src/ui/session.tsx`, `src/web/Dashboard.tsx`, `src/auth/{useSession,signOut,authorizedRequest,developmentLogin,androidDevLogin}.ts`, `src/features/events/client.ts`, `src/features/account/DeleteAccountPanel.tsx`, `src/features/messaging/useMessagingRealtime.ts`; `Session` type imports in `src/ui/current.ts`, `src/auth/account-context.ts`, `src/ui/session.tsx`. Env `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` (`src/env.ts:5-10`).

---

## 3. Realtime

### 3.1 Channel

| Item | Contract | Source |
|---|---|---|
| Topic | `messaging:<userId>` (lowercase UUID text) | `useMessagingRealtime.ts:62` |
| Type | private broadcast channel; client joins with its access token | same |
| Authorization (join/receive) | RLS on `realtime.messages` for `authenticated`: `extension='broadcast' and topic = realtime.topic() and topic = 'messaging:' \|\| auth.uid()` | `20261115030000_messaging_realtime.sql:8-11` |
| Client publish | **denied** (no INSERT policy); verified by `tests/integration/local/test-messaging-realtime.mjs:76-82` | |
| Anonymous / other user's topic | join must fail | same test `:46-52` |
| Mounted by | `src/ui/Messages.tsx:68`, `src/ui/Requests.tsx:18` | |

### 3.2 Events

| Event | Payload | Emitted by | Recipients |
|---|---|---|---|
| `changed` | `{}` (Realtime adds `id`; test requires no other keys: `test-messaging-realtime.mjs:94`) | `messaging_realtime_private.emit(recipient)` → `realtime.send('{}', 'changed', 'messaging:'\|\|recipient, true)` (`:13-22`) | see triggers |
| `typing` | `{conversationId: uuid, userId: uuid, isGroup: boolean, typing: boolean}` | `public.messaging_typing(conversation_in, group_in, typing_in)` (`20261115040000_messaging_typing.sql:4-32`) | every member ≠ actor with `safety_pair_allowed(actor, member)` |

Triggers emitting `changed` (`20261115030000_messaging_realtime.sql:118-146`):

| Table / op | Recipients |
|---|---|
| `public.messages` INSERT | active participants (`left_at is null`) of the conversation, filtered by `sender = member or safety_pair_allowed(member, sender)` |
| `active_friends_private.messages` INSERT | active group members, same filter |
| `public.conversation_participants` INSERT/DELETE/UPDATE (when row changed) — **or**, on legacy DBs without that table, `social_private.read_states` INSERT/UPDATE | all active members + the changed user (so a leaver gets a final event); legacy: both users of `public.conversations` |
| `active_friends_private.group_members` INSERT/DELETE/UPDATE | active members + changed user |
| `active_friends_private.groups` UPDATE of `name` | active members |
| `public.connections` INSERT/UPDATE/DELETE | `user_a`, `user_b` |
| `public.blocks` INSERT/DELETE | `blocker_id`, `blocked_id` |

Semantics: emitted inside the writing transaction (delivered only on commit); failures swallowed with `raise warning` and never roll back the write (`:19-21`); at-most-once, no replay/history; no message content ever. No-op read updates must not emit (`when (old.* is distinct from new.*)`; test `:96-101`). A Postgres `LISTEN/NOTIFY` fan-out through an API WebSocket/SSE endpoint reproduces this if the SQL `realtime.send` is shimmed to `pg_notify` (or an outbox) and auth checks `topic == 'messaging:'+verified sub`.

### 3.3 Typing HTTP endpoint

`POST /api/conversations/:conversationId/typing`, body strict `{typing: boolean, isGroup: boolean}`, no query → `200 {"ok":true}` (`api/social.ts:75-83`, `shared/messaging.ts:34-35`). Rate limit 120/min/user. Errors via social mapping (403 for `42501` when `canSend` false; 400 `"Invalid typing status."`). SQL derives actor via `safety_private.actor()`, validates membership through `get_active_friends_group` (group) or `social_history(...).canSend` (direct).

### 3.4 Frontend consumption (`src/features/messaging/useMessagingRealtime.ts`)

- On `changed` or on `SUBSCRIBED`: mark dirty; after 30 ms debounce, wait for in-flight queries, then `invalidateQueries` for keys `inbox, groups, activity, message-history, connections`; loop while dirty; skip while `document.visibilityState === 'hidden'`; focus/online/visibility re-trigger (`:7,34-58,87-89`).
- On `typing`: validate `TypingEventSchema`; ignore own `userId`; replace entry keyed by (conversationId,isGroup,userId); `typing:true` → expires after 5 s; keep ≤64 peers (`:64-74`).
- Status `CHANNEL_ERROR|TIMED_OUT|CLOSED` → `error = "Live updates are unavailable."`, clears typing; UI shows "Reconnect live updates" which re-subscribes (`:81-84`, `src/ui/Messages.tsx:106`). No polling fallback.
- Rejoin after `removeChannel` completes (serialised) (`:10,59-61,96`).
- Sender side (`src/features/messaging/useConversationTyping.ts`): sends `true` at most every 2 s while typing, `false` after 2.5 s idle, on blur, hide, unmount; 3 s timeout; serialized; failures ignored.
- Token refresh: supabase-js pushes refreshed JWTs to the socket; a replacement must re-auth the socket or reconnect on refresh.

---

## 4. Push notifications

### 4.1 Device registration (`api/push.ts`)

| Route | Body (strict) | Success | Errors |
|---|---|---|---|
| `POST /api/push/devices` | `{token: string 20–4096, platform?: 'android'}` (default android) | `204`; upsert `push_devices(token,user_id,platform,last_seen_at=now())` on conflict `token` → token moves to the newest account | no DB `503 "Notifications are not available right now."`; bad/no token `401 "Sign in to enable notifications."`; body `400 "Invalid device registration."`; DB `502 "Could not enable notifications. Try again."` |
| `DELETE /api/push/devices` | `{token}` | `204`; deletes where `token` and `user_id = caller` (no-op if not owner) | `401 "Sign in again."`; `400 "Invalid device."`; `502 "Could not update notifications. Try again."` |

Order: rate limit → 503 → 401 → 400 (`api/push.ts:22-46`). Client-supplied user ids ignored (`tests/unit/api-push.test.ts:43`).

Client (`src/platform/push.ts`): opt-in per account per device in `localStorage` `pebble.push.enabled.<userId>`; last token in `pebble.push.token`; Android channel id `default`, importance 4; register via Capacitor FCM token; 10 s timeout; on app start `PushBridge` re-POSTs the token if enabled (`src/platform/PushBridge.tsx:27`); logout/disable DELETEs the token and `PushNotifications.unregister()` within 3 s (`push.ts:148-185`; `disablePush` `:181`). Tap handler routes by `data.kind`: `message|connection_request|connection_accepted` → `/messages`, `dating_match` → `/matchmaking?mode=dating` (`push.ts:43-47`).

### 4.2 Outbox (DB triggers, `20261104060000_push_notifications.sql`, `20261104060100_push_accepted_and_match.sql`)

| Kind | Trigger | Recipient | `ref` (dedupe) |
|---|---|---|---|
| `message` | AFTER INSERT `public.messages` (skips `sender_id is null`) | each active participant ≠ sender with ≥1 device and no block either way | `conversation_id::text` |
| `connection_request` | AFTER INSERT `public.connections` | the non-initiator, if has device and no block | `''` |
| `connection_accepted` | AFTER UPDATE `connections` when `pending → accepted` | `initiated_by` | `''` |
| `dating_match` | AFTER UPDATE `public.dating_matches` when `pending → matched` | `initiated_by` only | `''` |

All `on conflict (user_id, kind, ref) where sent_at is null do nothing` (one pending alert per user/kind/ref); exceptions swallowed. Group (active friends) messages do **not** enqueue pushes. In-app notification preferences are **not** consulted (`docs/PUSH-NOTIFICATIONS.md` "Behaviour and limits").

### 4.3 Dispatcher (`api/push-dispatcher.ts`, `api/push-dispatcher-main.ts`)

- Runs only if `PUSH_DISPATCH_ENABLED === 'true'`; requires `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FIREBASE_PROJECT_ID`; optional `FIREBASE_SERVICE_ACCOUNT_JSON` (`client_email`,`private_key`) else ADC (`main:6-24`).
- Mode: one cycle and exit, or loop every `PUSH_DISPATCH_INTERVAL_MS` (≥1000) until SIGINT/SIGTERM (`main:27-49`). Failed cycle → `exitCode = 1`.
- Cycle (`runPushCycle`, `:31-54`): `push_claim(50, 120 s lease, 5 max attempts)` (`for update skip locked`, increments `attempts`, sets `claimed_until`) → per row send to every device token of the user → `sent` counts, `unregistered` deletes that token, else retry. Row left for retry iff `delivered == 0 && any retry && attempts < 5`; otherwise marked `sent_at = now()` (includes users with no devices and exhausted rows). Then prune `push_outbox` rows with `created_at < now() - 3 days`.
- FCM HTTP v1: `POST https://fcm.googleapis.com/v1/projects/{project}/messages:send`, scope `firebase.messaging`, body `{message:{token, notification:{title,body}, data:{kind}, android:{priority:'HIGH', notification:{channel_id:'default'}}}}` (`:108-118`). `UNREGISTERED` error code, or 400 whose message matches `/registration token/i` → `unregistered`; anything else → retry (`:120-128`).
- Texts (no names/content, `:19-26`): message "New message"/"Open Pebble to read it."; connection_request "New connection request"/"Someone would like to connect."; connection_accepted "Request accepted"/"Someone accepted your connection request."; dating_match "New match"/"Open Pebble to see it."
- Tests: `tests/unit/push-dispatcher.test.ts`, `tests/unit/api-push.test.ts`, `tests/unit/push-registration.test.tsx`, `tests/unit/push-bridge-lifecycle.test.tsx`.

---

## 5. Photo / file storage plumbing

No object store, no signed URLs. Bytes live in Postgres; the API streams them through authenticated endpoints and the browser makes blob URLs (`src/features/account/profile-photo-client.ts:11-16`).

| Step | Behaviour | Source |
|---|---|---|
| Upload | `PUT` raw body, `Content-Type: image/jpeg\|png\|webp`, ≤5 MB, query `expectedRevision`, `requestId` (uuid) | `api/profile-photo.ts:77-93,109-116` |
| Sniff | magic bytes JPEG `FF D8 FF`, PNG signature, `RIFF....WEBP`; 12 B–5 MB | `:29-31` |
| Process (sharp 0.35) | `limitInputPixels 16e6`, `failOn:'error'`, not animated, 1 page, 5 s timeout → `autoOrient` → fit inside 512×512 (no enlarge) → flatten on `#FAFBF7` → sRGB → baseline JPEG q80; output ≤262 144 B | `:34-39` |
| Store | base64 sent to RPC (`save_profile_photo`, `edit_profile_photo_gallery`); DB re-validates baseline JPEG (`photo_private.valid_jpeg`, 32–262 144 B) into `bytea`/`bytea[]` | `20261027000000_product_prerequisites.sql:1843-1881` |
| Read | RPC returns base64 → **re-sanitised through sharp on every read** (queued, 2 workers) → `image/jpeg` | `:164,180-181` |
| Concurrency | 2 uploads, 2 processing, 32 waiting reads × 5 s | `:8-27` |
| Admin thumbnail | `usage_admin_photo` → sharp 96×96 cover q70 | `api/usage.ts:181-193` |

Endpoints (all under `/api/matchmaking/profile-photo`, auth via matchmaking middleware; business rules belong to the profile agent): `GET /`, `PUT /`, `DELETE /`, `PUT /gallery`, `PATCH /gallery`, `PUT /gallery/caption`, `GET /gallery/:owner`, `GET /gallery/:owner/captions`, `GET /gallery/:owner/:revision/:position` (binary), `GET /reference/:owner`, `GET /:owner/:revision` (binary; revision 0 = current). Error envelope `{error}`; codes `PH409`→409, `PH429`→429, `PT404`/`42501`→404, `23514 profile_photo_gallery_size`→409, `22023`/`23514`→400, `28000`→401, else 503 (`:44-54`). Admin: `GET /api/usage/admin/photo/:id`.

Supabase Storage is enabled in `config.toml:114-117` but unused; no buckets/policies in migrations.

---

## 6. Background processes

| Process | Runs as | Schedule | Needs | Source |
|---|---|---|---|---|
| API server | Cloud Run service `pebble-api` | always | service key, publishable key | `scripts/deploy-api.sh` |
| Push dispatcher | Cloud Run Job `pebble-push-dispatcher[-sandbox]`, 1 task, 120 s timeout, no retries | Cloud Scheduler `* * * * *` UTC | service key, FCM via runtime identity | `scripts/deploy-workers.mjs:24-37` |
| Event-group worker | Cloud Run Job | `*/2 * * * *` | **signs in as an Auth user** (password) | `scripts/deploy-workers.mjs:25`, `api/event-group-worker-main.ts:9-11` |
| Active-friends worker | in-process from API requests (`runActiveFriendsCycle` on join/ready/check); standalone `api/active-friends-worker-main.ts` exists but is not scheduled | on demand | service key | `api/active-friends.ts:49,55` |
| `pg_cron` `pebble-active-friends-expiry-v1` | DB | `* * * * *` | — | `20261028000300_active_friends.sql:640-642` |
| `pg_cron` `pebble-map-cache-purge` | DB | `*/15 * * * *` | — | `20261117030000_map_cache_purge_cron.sql:5` |
| `pg_cron` `pebble-ingest-dining` | DB → `pg_net` → edge fn | `0 10,11 * * *` | Vault secrets | `20261117020000_dining_cron_every_environment.sql:37` |
| `pg_cron` `pebble-ingest-sbengaged` / `pebble-enrich-sbengaged` | DB → edge fn | `17 * * * *` (producer) / `20 * * * *`; enrich `*/5` | Vault | `20261117040000_sbengaged_producer_every_environment.sql:13-14` |
| Embedding (sync) | trigger `trg_user_interests_embed` → `get_gemini_embedding` → `http` ext → edge fn `embed-interest` | per write | Vault `pebble_project_url`, `pebble_embed_secret` | `20261016130000_hosted_services.sql:4-35`, `20260925000002_embeddings.sql:77` |

Edge functions to port off the edge runtime: `embed-interest`, `ingest-dining`, `ingest-nutrislice`, `ingest-sbengaged`, `enrich-sbengaged`, `export-sbengaged`, `ingest-sbu-hospital`, `ingest-ticketmaster` (`supabase/functions/`, all `verify_jwt=false`, auth by shared header secrets).
Extensions in use: `postgis`, `pgcrypto`, `uuid-ossp`, `pg_net`, `http`, `pg_cron`, `supabase_vault` (+ `vector` for embeddings).

---

## 7. Tables owned by this domain

### 7.1 `public.push_devices`

| Column | Type | Constraint |
|---|---|---|
| `token` | text | PK; `char_length between 20 and 4096` |
| `user_id` | uuid | not null, FK `auth.users(id)` on delete cascade |
| `platform` | text | not null default `'android'`, check in (`'android'`) |
| `created_at` | timestamptz | not null default now() |
| `last_seen_at` | timestamptz | not null default now() |

Index `push_devices_user_idx (user_id)`. RLS on, no policies; `anon/authenticated` no privileges; `service_role` SELECT/INSERT/UPDATE/DELETE (`20261114010000_push_service_grants.sql`). **Migrate** (else users must re-enable push).

### 7.2 `public.push_outbox`

| Column | Type | Constraint |
|---|---|---|
| `id` | bigint identity | PK |
| `user_id` | uuid | not null FK auth.users cascade |
| `kind` | text | check in (`message, connection_request, connection_accepted, dating_match`) |
| `ref` | text | not null default `''` |
| `created_at` | timestamptz | default now() |
| `attempts` | int | default 0 |
| `claimed_until`, `sent_at` | timestamptz | nullable |

Indexes: `push_outbox_pending_idx (id) where sent_at is null`; unique `push_outbox_pending_unique (user_id, kind, ref) where sent_at is null`. Functions: `push_claim(int,int,int)` (service_role), `push_enqueue_*` triggers. Data migration: optional (transient, pruned after 3 days).

### 7.3 Photos (plumbing) — `photo_private`

- `photos(user_id uuid PK FK cascade, revision bigint 1..2^53-1, jpeg bytea null check valid_jpeg, extra_jpegs bytea[] not null default '{}', updated_at timestamptz)`; check `profile_photo_gallery_size`: `cardinality(extra_jpegs) <= 3 and (jpeg is not null or cardinality = 0)`.
- `requests(user_id FK cascade, request_id uuid, fingerprint bytea, revision bigint, has_photo bool, created_at, gallery_action text null, PK(user_id,request_id))` — idempotency + rate-limit ledger.
- `captions(user_id FK cascade, image_sha bytea(32), caption text 1–40, updated_at, PK(user_id,image_sha))`, pruned by trigger `prune_photo_captions`.
- All RLS on, no client grants. **Migrate all** (photos are the only copy).

### 7.4 Usage telemetry — `usage_private`

`daily(user_id FK cascade, day date, seconds int 0..86400, profile_opens int ≥0, PK(user_id,day))` + index on `day`; `presence(user_id PK FK cascade, last_beat timestamptz)` (`20261125000000_usage_dashboard.sql:21-36`). Admin allowlist via `DASHBOARD_ADMIN_USER_IDS` (`api/env.ts:24`).

### 7.5 Realtime

`messaging_realtime_private` schema (functions only, no tables). Depends on Supabase-owned `realtime.messages`, `realtime.send`, `realtime.topic()` (stand-in: `tests/integration/sql/realtime-bootstrap.sql`).

### 7.6 `auth.*` (Supabase-owned) — what to migrate

| Table/column | Needed for | Notes |
|---|---|---|
| `auth.users.id` | everything (~37 FKs, `auth.uid()`) | keep UUIDs unchanged |
| `email` | sign-in, lookup, Settings display | stored lowercase |
| `encrypted_password` | password sign-in | bcrypt (`$2a$`/`$2b$`, cost 10 typical in GoTrue); verify with any bcrypt lib; NULL for Google-only users |
| `email_confirmed_at` (`confirmed_at` is generated) | confirmation gate, Garden | |
| `created_at` | Garden 7-day rule, admin "joinedAt" via `account_profiles` | |
| `last_sign_in_at`, `updated_at` | optional | |
| `is_anonymous`, `is_sso_user`, `deleted_at`, `banned_until` | SQL predicates | all false/null in practice (anonymous disabled) |
| `raw_app_meta_data` | `{provider, providers[]}` + ops markers (`pebble_development`, `pebble_demo_seed`, `pebble_local_group_worker`) | |
| `raw_user_meta_data` | Google profile (`name`, `full_name`, `avatar_url`, `picture`, `email_verified`, `sub`, `iss`) | not read by app |
| `email_change`, `email_change_token_*`, `recovery_token`, `confirmation_token`, `reauthentication_token` | in-flight flows | safe to drop (users re-request) |
| `auth.identities(user_id, provider 'email'\|'google', provider_id, identity_data, email, last_sign_in_at)` | Google linking (`provider_id` = Google `sub`); Settings "Sign-in methods" list | must migrate to keep Google accounts linked |
| `auth.sessions`, `auth.refresh_tokens` | live sessions | migrating keeps users signed in; dropping forces re-login (open question) |
| `auth.mfa_*`, `auth.one_time_tokens`, `auth.flow_state` | — | unused / transient |

Role model to recreate in plain Postgres: `anon`, `authenticated`, `service_role` (BYPASSRLS), plus grants: ~106 `grant ... to authenticated|service_role` statements in migrations; many functions `revoke ... from public, anon, authenticated` then grant to one role. `safety_private.maintenance()` checks `session_user` has `rolsuper or rolbypassrls` (`20261027000000_product_prerequisites.sql:516-521`).

---

## 8. Open questions / ambiguities

1. **Google OAuth on Android.** Same `signInWithOAuth` call as web; nothing uses `skipBrowserRedirect`, `@capacitor/browser`, or a native Google SDK. The WebView itself navigates to Google, which Google blocks for embedded WebViews (`disallowed_useragent`), and the custom-scheme return relies on Android intent handling. `docs/app-access.md:26` says "Google is not activated". Treat Android Google sign-in as **unverified/likely broken**; decide whether the rewrite must support it (Custom Tabs + PKCE + deep link would be the usual design).
2. **Hosted email templates / flow format.** Repo has none; hosted dashboard may use `token_hash` templates. The callback accepts implicit hash, `?code`, and `?token_hash`; which one production emails produce is unknown.
3. **Hosted auth settings** (Site URL, redirect allow-list, rate limits, SMTP sender, whether confirmations are on) live in the Supabase dashboard, not the repo.
4. **Session migration**: carry over `refresh_tokens` (opaque 12-char strings in GoTrue) or force everyone to sign in again.
5. **JWT signing**: whether production uses legacy HS256 secret or asymmetric signing keys is not in repo; irrelevant if all verification moves server-side, but matters if old tokens must remain valid during cut-over.
6. **`/api/auth` limiter keys on `request.socket.remoteAddress`** — behind Firebase/Cloud Run that is the proxy, so 10 lookups per 10 min may be shared by all users. The endpoint is unused by the frontend; keep, fix, or drop?
7. **Docs vs code drift**: `docs/api-routes-and-security.md` claims a global 600/15 min limit, events 300/15 min, 60 s event caching and `TRUST_PROXY_HOPS`/`LOG_CLIENT_IP`; none exist in code (code: events 100 & 600/15 min, `trust proxy 1`, `no-store`). Contract follows code.
8. **Express default HTML** for malformed JSON/unknown routes outside matchmaking/social — keep byte-compatible or standardise to `{error}`? Frontend tolerates non-JSON (falls back to a generic message).
9. **Anonymous users** are rejected by `transport.verify` but accepted by push/account/usage; harmless while anonymous sign-ins are disabled.
10. **Which messaging storage is live** (native `conversation_participants` vs legacy `social_private.read_states`) determines which realtime triggers exist on production (`20261115030000_messaging_realtime.sql:123-135`).
11. **Push preferences** in detailed settings are ignored by the server; group (active-friends) messages never push. Intentional per docs, but confirm.
12. **`signInWithOtp(shouldCreateUser:false)` leaks account existence** via its error; current UI surfaces that. Keep parity or harden.
13. **Event-group worker legacy path** `EVENT_GROUP_WORKER_JWT` (static JWT) still supported (`api/event-worker-auth.ts:14-16`); a rewrite needs an equivalent machine credential.
14. Express-rate-limit default 429 for typing is plain text, not `{error}`; frontend ignores typing failures, so either is fine.
