# Contract: account, profile, settings, usage, garden economy

Status: derived from code on branch `rebuild`. Code wins over `docs/*.md`.
Scope: the HTTP contract the React app depends on, plus the business rules in the
final SQL function definitions. 65 migrations in `supabase/migrations/` were read; where a
function was redefined, renamed or wrapped, the **final** chain is documented.

Abbreviations: `M/` = `supabase/migrations/`; `PP` = `M/20261027000000_product_prerequisites.sql`.
"Actor" = the verified user id from the bearer token.

---

## 0. Cross-cutting HTTP behaviour

### 0.1 Global middleware (`api/index.ts`)
- `trust proxy = 1` (index.ts:25). All IP-keyed rate limits use the first proxy hop.
- Every `/api/*` response gets `Cache-Control: private, no-store` (index.ts:27-30). Most routers then override it to `no-store`.
- CORS (index.ts:32-37): allowed origins `https://localhost`, `capacitor://localhost`, plus the comma-separated `CORS_ORIGINS` env. Requests with no `Origin` are allowed. Allowed request headers: `Authorization`, `Content-Type`, `X-Pebble-Onboarding`. `maxAge 600`.
- `express.json()` app-wide, default 100 kB limit (index.ts:39).
- JSON parse/size errors under `/api/matchmaking/*` return `400 {"code":"invalid","error":"Invalid matching request body."}` (`api/matching-body-errors.ts:5-12`). Under `/api/garden`, `/api/account` and `/api/usage`, no handler exists, so Express 5's default HTML 400/413 is returned. The frontend treats that as a generic failure.

### 0.2 Authentication modes
| Mode | Used by | Rule |
|---|---|---|
| **MA** (matching actor) | all `/api/matchmaking/*` in this domain | `Authorization` must match `/^Bearer (\S+)$/i` and the token must be ≤8192 chars. It is verified with Supabase `auth.getUser(token)` using the service key. A user with `is_anonymous === true` or a non-UUID id is rejected (`api/matchmaking.ts:140-144, 251-263`). A verifier error with no status or a status ≥500 is a provider failure. The verified token is then forwarded so SQL sees `auth.uid()`. |
| **GA** (garden actor) | `/api/garden` | Same verifier, with the token regex `/^Bearer (\S{1,8192})$/i` (`api/garden.ts:9-16`). |
| **SR-verify** | `/api/account`, `/api/usage/*` | Service-role `auth.getUser(token)` with the token regex `/^Bearer\s+(\S+)$/i`. It does **not** check `is_anonymous`. |
| SQL `safety_private.actor()` | photo, showcase, prompts RPCs | `auth.uid()` must exist in `auth.users` with `is_anonymous = false`, else SQLSTATE 28000 (`PP:2112-2115`). |
| SQL `auth.uid()` only | account, details, settings, customization own-reads/writes | null → 28000. |

MA failure envelopes (from the matchmaking router's error handler, `api/matchmaking.ts:421-425`). These apply to **every** `/api/matchmaking/*` endpoint below, including the photo sub-router:
- No transport configured: `503 {"code":"unavailable","error":"Matching service is not configured."}`
- Missing, bad or too-long token, invalid user, or anonymous user: `401 {"code":"auth","error":"Sign in with a valid session to use matching."}`
- Verifier threw: `503 {"code":"provider","error":"Matching service failed. Please try again."}`

### 0.3 Error envelope by router (the frontend parses these strictly)
| Router | Envelope | `code` enum (shared schema) |
|---|---|---|
| account/profile core (`api/matchmaking.ts`) | `{code,error}` | `auth,invalid,unavailable,provider,malformed` (`MatchingErrorSchema`, `shared/matchmaking.ts:53`), error ≤160 chars |
| profile-details | `{code,error}` | `auth,invalid,conflict,unavailable,provider,malformed` (`ProfileDetailsErrorSchema`) |
| detailed-settings | `{code,error}` | same as details (`DetailedSettingsErrorSchema`) |
| profile-customization | `{code,error}` | above + `not_found` (`ProfileCustomizationErrorSchema`) |
| profile-photo | `{error}` only. The client parses it with `z.object({error:z.string().max(200)}).strict()` (`src/features/account/profile-photo-client.ts:13`) | — |
| garden, account deletion, usage | `{error}` | — |

The details and settings clients also require the status to match the code: auth=401, invalid=400, conflict=409, unavailable=503, provider=503, malformed=502. A mismatch is treated as `provider` (`src/features/account/profile-details-client.ts:31-33`, `detailed-settings-client.ts:25-27`).

### 0.4 Readback-verification pattern (must be preserved)
Every revisioned write echoes the new snapshot. Both server and client check `revision === expectedRevision + 1` and that the echoed values equal the sent values. A mismatch returns 502 `malformed`. The rewrite must return the stored document from the same transaction.

---

## 1. Endpoint table

| ID | Method | Path | Auth | Rate limit | Backing RPC (today) |
|---|---|---|---|---|---|
| A1 | GET | `/api/matchmaking/account` | MA | none | `get_account` |
| A2 | PUT | `/api/matchmaking/account` | MA | none | `get_account` → `save_account` |
| A3 | GET | `/api/matchmaking/account-profile` | MA | none | `get_account` |
| A4 | PUT | `/api/matchmaking/account-profile` | MA | none | `get_account` → `save_account` |
| A5 | GET | `/api/matchmaking/profile` | MA | none | `get_matchmaking_profile` |
| A6 | PUT | `/api/matchmaking/profile` | MA | none | `get_account` → `save_account` |
| A7 | DELETE | `/api/account` | SR-verify | 5/h/IP (all methods on the router) | Supabase `auth.admin.deleteUser` |
| D1 | GET | `/api/matchmaking/profile-details` | MA | none | `get_profile_details` |
| D2 | PUT | `/api/matchmaking/profile-details` | MA | none | `save_profile_details` |
| S1 | GET | `/api/matchmaking/detailed-settings` | MA | none | `get_detailed_settings` |
| S2 | PUT | `/api/matchmaking/detailed-settings` | MA | none | `save_detailed_settings` |
| C1 | GET | `/api/matchmaking/profile-customization` | MA | none | `get_profile_customization` |
| C2 | PUT | `/api/matchmaking/profile-customization` | MA | none | `save_profile_customization` |
| C3 | GET | `/api/matchmaking/profile-customization/:owner` | MA | none | `get_profile_showcase` |
| C4 | GET | `/api/matchmaking/profile-customization/:owner/prompts/:mode` | MA | none | `get_profile_prompts` |
| PH1 | GET | `/api/matchmaking/profile-photo` | MA | none | `get_profile_photo_state` |
| PH2 | PUT | `/api/matchmaking/profile-photo?expectedRevision&requestId` (image body) | MA | 2 concurrent uploads per process + SQL quota | `save_profile_photo`, `get_profile_photo_state` |
| PH3 | DELETE | `/api/matchmaking/profile-photo?expectedRevision&requestId` | MA | SQL quota | same |
| PH4 | GET | `/api/matchmaking/profile-photo/reference/:owner` | MA | none | `get_profile_photo_reference` |
| PH5 | GET | `/api/matchmaking/profile-photo/:owner/:revision` | MA | CPU queue | `read_profile_photo` |
| PH6 | GET | `/api/matchmaking/profile-photo/gallery/:owner` | MA | none | `get_profile_photo_gallery` |
| PH7 | PUT | `/api/matchmaking/profile-photo/gallery?expectedRevision&requestId` (image body) | MA | 2 concurrent + SQL quota | `edit_profile_photo_gallery`(append), `get_profile_photo_gallery` |
| PH8 | PATCH | `/api/matchmaking/profile-photo/gallery` | MA | SQL quota (move) | `edit_profile_photo_gallery`(move/remove) |
| PH9 | PUT | `/api/matchmaking/profile-photo/gallery/caption` | MA | none | `set_profile_photo_caption` |
| PH10 | GET | `/api/matchmaking/profile-photo/gallery/:owner/captions` | MA | none | `get_profile_photo_captions` |
| PH11 | GET | `/api/matchmaking/profile-photo/gallery/:owner/:revision/:position` | MA | CPU queue | `read_profile_photo_slot` |
| G1 | GET | `/api/garden` | GA | 120/min/IP (before auth) | `garden_account(null)` |
| G2 | POST | `/api/garden` | GA | 120/min/IP + SQL 60 cmds/min/account | `garden_account(cmd)` |
| U1 | POST | `/api/usage/heartbeat` | SR-verify (60 s token memo) | 12/min/user | `usage_heartbeat` |
| U2 | POST | `/api/usage/profile-open` | SR-verify (memo) | 300/h/user | `usage_profile_open` |
| U3 | GET | `/api/usage/summary` | **public** | 60/min/IP; 30 s server cache | `usage_public_summary` |
| U4 | GET | `/api/usage/me` | SR-verify (fresh) | 60/min/user | `usage_my_stats` |
| U5 | GET | `/api/usage/admin/users` | admin | 60/min/user; 15 s cache | `usage_admin_users` |
| U6 | GET | `/api/usage/admin/photo/:id` | admin | 600/min/user | `usage_admin_photo` |

Route registration: `api/index.ts:63,65,87,93`. Sub-routers are mounted in `api/matchmaking.ts:265-276` after the MA middleware.
Express matching order inside profile-photo (`api/profile-photo.ts`) is significant: `/gallery/:owner/captions` is matched before `/gallery/:owner` and `/gallery/:owner/:revision/:position`, and `/reference/:owner` is matched before `/:owner/:revision`.

---

## 2. Endpoints in detail

### A1 GET /api/matchmaking/account
- Request: no params, no body requirements.
- Header `X-Pebble-Onboarding: progressive` (sent only by `src/features/matchmaking/client.ts:23`, which is the current client):
  - present → `completed` is the SQL-computed progressive array.
  - absent → `completed` is replaced with `legacyAccountChapters(account)` (`api/matchmaking.ts:337-339`, `shared/account.ts:23-29`).
- 200 body: `AccountSchema` (`shared/account.ts:15-20,43`):
  `{ profile: MatchingProfile|null, preferences:{intents:string[],usual:("Mornings"|"Afternoons"|"Evenings"|"Weekends")[],distance:""|"Nearby"|"5 miles"|"10 miles",group:""|"One-on-one"|"Small groups"|"Either"}, settings:{notifications:bool,availability:bool,discoverable:bool,location:bool}, completed:number[] }`, all strict.
- Defaults when there is no `account_settings` row (`PP:116-118`): preferences `{"intents":[],"usual":[],"distance":"","group":""}`, settings `{"notifications":true,"availability":true,"discoverable":true,"location":false}`.
- `profile` is assembled from three sources (`PP:105-120`):
  1. Start from `get_matchmaking_profile()` (the `profiles` row plus `user_interests` and `availability`, or null).
  2. If an `account_profiles` row exists, take `(p ?? {birthdate:null,location_city:null,interests:[],availability:[]}) ∥ {username,display_name,bio,avatar_url from account_profiles}`.
  3. `interests` are ordered by `text` using the DB collation. `availability` is ordered by `dow,start,end` with times formatted `HH24:MI:SS` and `24:00:00` preserved (`M/20261008220000_matchmaking_profile_rpcs.sql:6-19`).
- `completed` = `reconciliation_chapters(profile, preferences)` (§3.1). It is computed on read, and the stored `account_settings.completed` is **never read**.
- Errors: SQL 28000 → `401 {code:auth,"Your session has expired. Sign in again."}`. A response that fails `AccountSchema` → `502 {code:malformed,"Matching service returned an invalid response."}`. Other errors → 503 `provider` (`api/matchmaking.ts:229-247`).
- Side effects: none.
- Frontend: `src/auth/useUnifiedAccount.ts:50,71` via `src/features/matchmaking/client.ts:46`.

### A2 PUT /api/matchmaking/account
- Body: `SaveAccountSchema` (`shared/account.ts:44-53`) = `AccountSchema` plus optional `initialTimeZone` (string ≤100, matching `/^(?:UTC|[A-Za-z_]+\/[A-Za-z0-9_+/-]+)$/`). Zod refinements:
  - `completed` must be `[0..n-1]` with n≤4.
  - `profile` is non-null.
  - `profile.interests` passes `interestSelectionProblem(…, requireMinimum=false)`: ≤5, each trimmed 1..120, unique after trim, ≤2 custom (a custom label is one not in the 11 provided choices, matched exactly).
  - `completed.length ≤ completedAccountChapters(value).length`.
  - `MatchingProfileSchema` (`shared/matchmaking.ts:18-25`):
    - `username` trimmed 1..80; `display_name` trimmed 1..120; `bio` ≤1000 or null; `birthdate` ISO date or null; `location_city` trimmed ≤120 or null.
    - `avatar_url` is an https URL ≤2048 with a valid TLD label and port ≤65535, or null.
    - `interests` ≤30 unique labels (trimmed 1..120).
    - `availability` ≤56 windows `{dow 0..6, start_time,end_time "HH:MM:SS"|"24:00:00"}` with start<end and no overlap on the same dow.
- Server steps (`api/matchmaking.ts:282-291, 343-347`):
  1. 400 `{code:invalid,"Invalid account data. No changes were saved."}` if the body fails the schema.
  2. `previous = get_account()`.
  3. Username check (`checkUsernameWrite`, `shared/username.ts:9-12`). If `value.trim() === previous.username.trim()`, the trimmed value is kept as-is, so legacy handles survive. Otherwise the username is `trim().toLowerCase()` and must match `/^[a-z0-9._]{3,30}$/`; failing that gives `400 {code:invalid,"Use 3-30 lowercase letters, numbers, . or _ for your username."}`.
  4. Let `before = completedAccountChapters(previous).length`. If `completedAccountChapters(next).length < before` or `next.completed.length > before+1`, return `400 {code:invalid,"Preserve required fields and complete chapters sequentially."}`.
  5. Call `save_account(next)` (§3.1). The 200 body is the account from `get_account`, passed through the same `X-Pebble-Onboarding` mapping as A1.
- SQL error mapping: 23505 → `400 {code:invalid,"That username is taken. Choose another."}`. 22023/23514 → `400 {code:invalid,"Check your profile fields and try again."}`. 28000 → 401. PGRST202/42883 → 503 unavailable. Anything else (25001, 42501, P0001) → 503 provider.
- Side effects: see §3.1. It writes `account_profiles`, `profiles`, `user_interests` (delete/insert, plus an embedding trigger), `availability` (full replace), `account_settings` (upsert), and possibly `matching_private.scoring_settings`.
- Idempotency: the full document is replaced. The `completed` progression is checked against the stored state, so a replay of the same document is accepted. There is no request id.
- Frontend: `src/auth/useUnifiedAccount.ts:68`. The client first re-reads A1 and merges dirty fields, then sends `completed = [0..max(len)-1]`. Afterwards it re-reads A1 and requires profile, preferences and settings to be equal and `completed` to be at least as long as what it sent (`useUnifiedAccount.ts:50-73`).

### A3 GET /api/matchmaking/account-profile
- 200: `AccountProfileResponseSchema` = `{profile: {username,display_name,bio,avatar_url}|null}`. It is projected from A1's profile (`api/matchmaking.ts:324-328`).
- Frontend: `src/features/matchmaking/useMatchmaking.ts:125`.

### A4 PUT /api/matchmaking/account-profile
- Body: `AccountProfileSchema` (strict, with the 4 identity fields). Failure → `400 {code:invalid,"Invalid account profile. No changes were saved."}`.
- If a profile exists and `previous.username !== body.username`, the response is `409 {code:unavailable,"Reload your existing identity before editing."}`. **The username cannot be changed through this endpoint.**
- Otherwise the server writes `{...previous, profile:{...(previous.profile ?? {birthdate:null,location_city:null,interests:[],availability:[]}), ...body}, completed: previous.completed.length ? previous.completed : [0]}` through the A2 logic.
- 200: `{profile:{username,display_name,bio,avatar_url}}` (`SavedAccountProfileResponseSchema`).
- Frontend: no current call site. `saveAccountProfile` is defined at `client.ts:45` but unused. Keep it for installed clients.

### A5 GET /api/matchmaking/profile
- 200: `{profile: MatchingProfile|null}`. This is the raw `get_matchmaking_profile()` from `profiles` and is **not** merged with `account_profiles`. In practice they agree because of the projection trigger in §4.
- Frontend: `src/features/matchmaking/useMatchmaking.ts:42,103`.

### A6 PUT /api/matchmaking/profile
- Body: `MatchingProfileSchema`. Failure → `400 {code:invalid,"Invalid matching profile. No changes were saved."}`.
- If there is no existing profile → `409 {code:unavailable,"Create your identity through onboarding first."}`.
- If any of `username,display_name,bio,avatar_url` differs from the previous value → `400 {code:invalid,"Edit identity on Profile, not matching preferences."}`.
- Otherwise the A2 logic runs with `{...previous, profile: body}`. 200: `{profile}`.
- Frontend: `useMatchmaking.ts:89,132`.

### A7 DELETE /api/account
- Router-level `express-rate-limit`: 5 requests per hour per IP, standard `RateLimit-*` headers, 429 body `{"error":"Too many attempts. Try again later."}` (`api/account.ts:14-20`).
- Order of checks (`api/account.ts:21-38`):
  1. No service client → `503 {"error":"Account deletion is not available right now."}`.
  2. No bearer → `401 {"error":"Sign in to delete your account."}`.
  3. Body ≠ exactly `{"confirm":"DELETE"}` (strict) → `400 {"error":"Type DELETE to confirm."}`.
  4. `getUser` fails → `401 {"error":"Sign in again to delete your account."}`.
  5. Delete fails → `502 {"error":"Account deletion could not be confirmed. Check whether you can still sign in, or email support before trying again."}`.
  6. Success → **204** with an empty body. `Cache-Control: no-store`.
- Side effect: the auth user is deleted. Every table in §5 cascades from `auth.users(id)` (`profiles` → `user_interests`, `availability`, connections, messages, …). The rewrite must delete these explicitly or keep the FK cascades.
- Frontend: `src/features/account/account-deletion-client.ts:6` ← `src/features/account/DeleteAccountPanel.tsx:24`. The client expects a `null` body (204).

### D1 GET /api/matchmaking/profile-details
- Any query keys → `400 {code:invalid,"Unexpected profile details request fields."}`. A body other than undefined or `{}` gives the same 400 (`api/profile-details.ts:26-37`).
- 200: `ProfileDetailsSchema` = `{revision:int≥0, facts:{education:string,occupation:string,languages:string[],visibility:{education:bool,occupation:bool,languages:bool}}}`.
- Virtual default when there is no row: `{"revision":0,"facts":{"education":"","occupation":"","languages":[],"visibility":{"education":false,"occupation":false,"languages":false}}}` (`PP:310-319`).
- Frontend: `src/features/account/useProfileDetails.ts:27,74` via `profile-details-client.ts:22`.

### D2 PUT /api/matchmaking/profile-details
- Body: `SaveProfileDetailsSchema` = `{expectedRevision:int 0..2^53-2, facts}` (strict, `shared/profile-details.ts:43-51`). The text fields:
  - must not contain NUL or a lone surrogate;
  - are length-limited in Unicode code points: education/occupation ≤120, each language ≤60;
  - languages: ≤12, each non-empty after `profileLanguageKey` (whitespace trim plus a fixed case-fold table), unique by key.
  - `education` and `occupation` may be `""`.
- SQL (`PP:323-354`):
  1. Same validation (`valid_profile_facts`, `PP:270-296`).
  2. READ COMMITTED is required, else 25001.
  3. Insert a revision-0 default row if none exists.
  4. `UPDATE … SET facts, revision=revision+1 WHERE revision=expected`. If no row matches → `PD409`, and the inserted row is rolled back.
- HTTP mapping (`api/profile-details.ts:10-21`):
  - PD409 → `409 {code:conflict,"Profile details changed. Reload before saving again."}`
  - 22023/23514/22P05/22021 → `400 {code:invalid,"Invalid profile details. No changes were saved."}`
  - PGRST301-303/28000 → 401 `auth` "Your session has expired. Sign in again."
  - PGRST202/42883/42P01/42501/25001 → 503 `unavailable` "Profile details are not available yet."
  - other → 503 `provider` "Profile details could not be confirmed. Reload before retrying."
  - schema-invalid response → 502 `malformed`.
- Readback guard: revision must equal expected+1 and every fact must match exactly, else 502 (`api/profile-details.ts:44-50`).
- 200: `ProfileDetails`. Writes `public.profile_details`.
- Idempotency: optimistic revision only. A retry after success returns 409.
- Frontend: `useProfileDetails.ts:71`.

### S1 GET /api/matchmaking/detailed-settings
- Query and body rules are the same as D1 (`api/detailed-settings.ts:26-37`). The `actorId` must be a 36-character UUID.
- 200: `DetailedSettingsSchema` = `{revision, settings:{messages,plans,matches,friendsDiscovery,datingDiscovery}, masters:{notifications,discoverable}|null, effective:{same 5 keys}}` (`shared/detailed-settings.ts:24-28`).
- Final SQL (`M/20261116030000_progressive_onboarding.sql:327-341`):
  - `revision` = the row revision, or 0.
  - `settings` = the row, or the default `{"messages":false,"plans":false,"matches":false,"friendsDiscovery":true,"datingDiscovery":true}`.
  - `masters` = `detailed_settings_masters(account_settings.settings)`. This is `{notifications,discoverable}` only when the stored settings is an object with exactly the 4 boolean keys. Otherwise it is null, including when there is no row (`PP:386-394`).
  - `effective`: messages, plans and matches = `masters.notifications AND choice`; friendsDiscovery and datingDiscovery = `masters.discoverable AND choice`. A null master is treated as false (`PP:397-405`).
- The zod refinement requires `revision 0 ⇒ settings == emptyDetailedSettings()` (`shared/detailed-settings.ts:9-11` defaults equal the SQL defaults).
- Frontend: `src/features/account/useDetailedSettings.ts:33,72` (used by `src/ui/Settings.tsx:283`, `src/ui/Discover.tsx:268`).

### S2 PUT /api/matchmaking/detailed-settings
- Body: `SaveDetailedSettingsSchema` = `{expectedRevision, settings:{5 booleans}}` (strict).
- SQL (`PP:438-462`):
  - `expectedRevision=0`: `INSERT revision=1 … ON CONFLICT DO NOTHING`. If the row already exists → `DS409`.
  - Otherwise: `UPDATE … revision=revision+1 WHERE revision=expected`. If no row matches → `DS409`.
  - READ COMMITTED is required.
- Mapping is the same as D2: DS409 → `409 {code:conflict,"Detailed settings changed. Reload before saving again."}` and invalid → "Invalid detailed settings. No changes were saved."
- Readback: revision must equal expected+1 and settings must be equal, else 502 (`api/detailed-settings.ts:44`).
- Writes `public.detailed_settings`. Frontend: `useDetailedSettings.ts:70`.

### C1 GET /api/matchmaking/profile-customization
- Query and body rules are the same as D1. The 401 text here is "Sign in to change your profile."
- 200: `ProfileCustomizationSchema` = `{revision, customization:{interestOrder:string[≤5], audiences:{education,occupation,languages ∈ both|friends|dating}, gardenItem: /^[a-z][a-z-]{0,39}$/|null, prompts?:ProfilePrompt[], datingBio?:string|null}}`.
- Default when there is no row: `{"revision":0,"customization":{"interestOrder":[],"audiences":{"education":"both","occupation":"both","languages":"both"},"gardenItem":null,"prompts":[],"datingBio":null}}` (`M/20261116050000_photo_captions_prompts.sql:168-171`).
- Rows saved before prompts existed come back **without** the `prompts`/`datingBio` keys. The schema allows that.
- Frontend: `src/features/account/profile-customization-client.ts:45` ← `useProfileCustomization` (`src/ui/Profile.tsx:468`, `src/ui/ProfileCustomization.tsx:139`).

### C2 PUT /api/matchmaking/profile-customization
- Body: `SaveProfileCustomizationSchema` = `{expectedRevision, customization}` (strict).
  - `prompts`: `ProfilePromptsSchema` (`shared/profile-prompts.ts:22-40`): items `{id ∈ catalog, answer, audience?}`, unique ids, ≤6 items. An answer is 1..150 chars, already trimmed, with no control characters. A dating-only id must have audience `dating` or omit it. At most 3 prompts show in each mode, counting `both` toward both modes.
  - `datingBio`: 1..1000 chars, already trimmed, or null.
- SQL (`M/20261116040000_profile_customization.sql:68-100`, patched by `M/20261116050000…:174-188`):
  1. Validate (`valid_profile_customization`, final at `…50000:138-166`). Keys ⊆ {interestOrder,audiences,gardenItem,prompts,datingBio}, and the first three are required.
  2. If `prompts` or `datingBio` is **omitted**, the stored value is kept (default `[]` / null).
  3. Each `interestOrder` label must exactly equal one of the actor's current `user_interests.text`, else 22023.
  4. `gardenItem` must be `'pebble'`, or a catalog item that is `movable` and appears in the actor's `garden_private.wallets.owned`, else 22023.
  5. Insert a default row (revision 0) if none exists, then `UPDATE … revision+1 WHERE revision=expected`. No match → `PC409`.
- Mapping (`api/profile-customization.ts:10-21`):
  - PC409 → `409 {code:conflict,"Your profile changed. Reload before saving again."}`
  - PC404 → `404 {code:not_found,"This profile isn’t available."}`
  - invalid → `400 {code:invalid,"Check your profile choices. No changes were saved."}`
  - unavailable → 503 "Profile choices are not available yet."
  - provider → 503 "Profile choices could not be confirmed. Reload before retrying."
- Readback: revision must equal expected+1, and `sameCustomization(saved, sent)` must hold. For the comparison, an omitted `prompts`/`datingBio` takes the saved value (`api/profile-customization.ts:39-56`).
- Writes `public.profile_customization`. Frontend: `profile-customization-client.ts:72`.

### C3 GET /api/matchmaking/profile-customization/:owner
- `owner` must be a UUID, else `400 {code:invalid,"Invalid profile reference."}`. Query keys are rejected.
- SQL `get_profile_showcase` (`…40000:104-119`):
  - If the photo-audience predicate (§3.6) is false → PC404 → 404 not_found.
  - Returns `{interestOrder: stored order filtered to labels still in the owner's user_interests, gardenItem: stored item if profile_garden_item_owned(owner,item) else null}`.
- 200: `ProfileShowcaseSchema` (strict). Frontend: `useProfileShowcase` ← `src/ui/Discover.tsx:187`.

### C4 GET /api/matchmaking/profile-customization/:owner/prompts/:mode
- `owner` must be a UUID and `mode` must be `friends|dating`, else 400.
- SQL `get_profile_prompts` (`…50000:192-205`):
  - If the audience check fails → 404.
  - The prompt's effective audience is its `audience`, else `dating` for a dating-catalog id, else `both`.
  - `mode=friends` returns prompts with audience in (both, friends).
  - `mode=dating` returns prompts with audience in (both, dating), but **only** when `actor=owner` or `dating_private.rules_pair(actor,owner)` is true. Otherwise it returns `[]`.
  - Stored order is preserved.
- 200: `{"prompts":[…]}` (strict). Frontend: `useProfilePrompts` ← `src/ui/Discover.tsx:192`.

### PH1 GET /api/matchmaking/profile-photo
- Any query → `400 {"error":"Unexpected photo request fields."}`.
- 200: `ProfilePhotoStateSchema` = `{revision:int≥0, hasPhoto:bool, updatedAt: ISO-8601 or null}`. The refinement requires revision 0 ⇒ `!hasPhoto && updatedAt===null`.
- SQL formats `updatedAt` as `YYYY-MM-DDTHH:MM:SS.ffffffZ` (UTC, microseconds, `PP:1888-1891`). The client compares this **string** for equality in its readback (`profile-photo-client.ts:41`), so the format must stay stable between writes and reads.
- Every photo response also sets `X-Content-Type-Options: nosniff` (`api/profile-photo.ts:57`).
- Frontend: `src/features/account/useProfilePhoto.ts:18` (`state`).

### PH2/PH3 PUT|DELETE /api/matchmaking/profile-photo
- Query: exactly `expectedRevision` (string matching `^(0|[1-9][0-9]{0,15})$`, value ≤2^53-2) and `requestId` (UUID). Anything else → `400 {"error":"Reload the photo state and retry with a valid request."}`.
- PUT body: raw bytes with `Content-Type` in `image/jpeg|image/png|image/webp`, ≤5 MB. Over the limit → `413 {"error":"Choose a photo up to 5 MB."}`. A non-image body (not a Buffer) → `400 {"error":"Choose a JPEG, PNG or WebP photo."}`.
  - **Order of checks:** upload admission, then body parse, then image processing (§3.5), then the query check.
- DELETE body: undefined or `{}`, else `400 {"error":"Unexpected photo fields."}`.
- Upload admission: at most 2 concurrent PUT uploads per process, else `503 {"error":"Photo uploads are busy. Try again shortly."}` (`api/profile-photo.ts:81-86`).
- SQL `save_profile_photo` (`PP:1892-1925`):
  - Validation: 3 keys; base64 length ≤349528; the decoded image must pass `valid_jpeg` (§3.5), else 22023.
  - Takes the per-owner advisory lock `pebble.photo.owner.v1:<actor>`.
  - **Idempotency:** if `(actor, requestId)` is already in `photo_private.requests`:
    - fingerprint (sha256 of the request JSON text) differs → PH409;
    - current revision ≠ the revision recorded for that request → PH409;
    - otherwise return the current state with no write.
  - A current revision ≠ expected → PH409.
  - Quotas (count of `requests` rows):
    - an upload is refused when `has_photo` rows number ≥5 in the last hour or ≥20 in 24 h → PH429;
    - a "remove when no photo exists" is refused when `NOT has_photo` rows number ≥5/h or ≥20/24 h → PH429. Gallery move/remove rows also count here because they are stored with has_photo=false.
    - Removing an existing photo is never quota-limited.
  - Upsert `photos` (revision=expected+1, `jpeg`=bytes or NULL, `updated_at`). `extra_jpegs` is **kept**. Insert a `requests` row.
  - NULLing `jpeg` while `extra_jpegs` is non-empty violates `profile_photo_gallery_size` (23514), which the API maps to `409 {"error":"Update Pebble to remove a photo from a gallery with multiple photos."}`.
- API then (`api/profile-photo.ts:63-76`):
  1. Requires the written state to have revision = expected+1 and `hasPhoto === (PUT)`, else `502 {"error":"Photo save could not be confirmed. Reload before retrying."}`.
  2. Re-reads PH1 and requires revision, hasPhoto and updatedAt to be equal, else `503 {"error":"The photo may already be saved. Reload its current state before retrying."}`.
  3. 200 = the confirmed state.
- Photo error mapping (`api/profile-photo.ts:44-54`):
  - 28000 → `401 "Sign in again to manage your photo."`
  - PH409 → `409 "Your photo changed. Reload its current state before trying again."`
  - PH429 → `429 "Photo change limit reached. Try again later."`
  - PT404/42501 → `404 "Photo unavailable."`
  - 23514 on `profile_photo_gallery_size` → 409 (above)
  - 22023/other 23514 → `400 "The photo request was rejected. Reload before retrying."`
  - else → `503 "Photo storage could not be confirmed. Reload before retrying."`
- Frontend: PUT from `src/ui/Profile.tsx:280` via `profile-photo-client.ts:42`. DELETE is supported by the client (`save(null,…)`) but has no current call site.

### PH4 GET /api/matchmaking/profile-photo/reference/:owner
- `owner` must be a UUID with no query, else `400 "Invalid photo reference."`.
- SQL (`PP:1937-1944`): audience fails → PT404 → 404. Returns `{revision, hasPhoto, updatedAt:null}`, or `{0,false,null}` when there is no row.
- Frontend: `useProfilePhoto.ts:18` (`reference`).

### PH5 GET /api/matchmaking/profile-photo/:owner/:revision
- `revision` matches `^(0|[1-9][0-9]{0,15})$`. **0 means "current".**
- SQL `read_profile_photo` (`PP:1945-1953`): the audience must pass. Returns the primary `jpeg` only if it is non-null and (`revision=0` or it matches), else PT404 → 404.
- API: the response must be `{revision:int>0, jpegBase64 ≤360000}`; for a non-zero request the revision must be equal, else `502 "Photo response could not be confirmed."`. The bytes are **re-sanitized** (§3.5, queued mode) and sent with `Content-Type: image/jpeg`.
- Frontend: `useProfilePhoto.ts:20`. The client rejects a content-type other than `image/jpeg` and a body >262144 bytes.

### PH6 GET /api/matchmaking/profile-photo/gallery/:owner
- SQL (`M/20261116030100_profile_photo_gallery.sql:20-26`): the audience check via `get_profile_photo_reference`, then `{revision, count}`, where count = 0 if `jpeg` is null else `1 + cardinality(extra_jpegs)`. Default `{0,0}`.
- 200 `ProfileGalleryStateSchema` (count 0..4; revision 0 ⇒ count 0). Error `400 "Invalid gallery reference."`.
- Frontend: `src/features/account/usePhotoGallery.ts:15`.

### PH7 PUT /api/matchmaking/profile-photo/gallery?expectedRevision&requestId
- Admission and image processing are as in PH2. A bad query or non-buffer body → `400 "Choose a JPEG, PNG or WebP photo and reload before retrying."`. Here the query is checked **before** image processing.
- Calls `edit_profile_photo_gallery({action:'append',expectedRevision,requestId,jpegBase64})`. Rules in §3.4.
- API readback: the echoed revision must equal expected+1, else `502 "Gallery save could not be confirmed. Reload before retrying."`. It then re-reads PH6 for the actor; a revision or count mismatch → `502 "Gallery changed. Reload before retrying."`. 200 = `{revision,count}`.
- Frontend: `src/ui/PhotoGallery.tsx:162`.

### PH8 PATCH /api/matchmaking/profile-photo/gallery
- Body: `ProfileGalleryChangeSchema`, a discriminated union on `action`: `{action:'move',expectedRevision,requestId,position 1..4,toPosition 1..4}` or `{action:'remove',expectedRevision,requestId,position}` (strict). Any query or invalid body → `400 "Invalid gallery edit."`.
- Same RPC and readback as PH7. Frontend: `PhotoGallery.tsx:163`.

### PH9 PUT /api/matchmaking/profile-photo/gallery/caption
- Body: `SavePhotoCaptionSchema` = `{expectedRevision, position 1..4, caption: string ≤60 raw, trimmed ≤40, no \p{Cc}}`. Any query or invalid body → `400 "Check the caption and try again."`.
- The API trims the caption before the RPC. An empty caption deletes it.
- SQL (`…50000:59-92`):
  - photo revision ≠ expected → PH409;
  - position > number of slots → PH409;
  - upsert or delete `captions` keyed by `sha256(slot image)`.
  - **The photo revision is not bumped.**
- Readback: `saved.revision === expectedRevision` (unchanged) and `captions[position-1] === (trimmed || null)`, else `502 "Caption could not be confirmed. Reload before retrying."`.
- 200 `PhotoCaptionsSchema` = `{revision, captions:(string 1..40|null)[≤4]}`. Frontend: `PhotoGallery.tsx:452`.

### PH10 GET /api/matchmaking/profile-photo/gallery/:owner/captions
- Audience check, then `{revision (0 if no row), captions: one entry per current slot in order, null when unset}` (`…50000:43-57`).
- Frontend: `usePhotoGallery.ts:44`.

### PH11 GET /api/matchmaking/profile-photo/gallery/:owner/:revision/:position
- `revision` matches `^[1-9][0-9]{0,15}$` (must be >0); `position` matches `^[1-4]$`. Otherwise `400 "Invalid photo reference."`.
- SQL (`…30100:28-41`):
  - audience check;
  - the revision must equal the **current** gallery revision, else PT404 (a stale revision is a 404, not a redirect);
  - the slot must be non-null.
- Response: `{revision, jpegBase64 ≤349528}`, re-sanitized and served as `image/jpeg`.
- Frontend: `usePhotoGallery.ts:27`.

### G1/G2 GET|POST /api/garden
- `express-rate-limit` 120/min per IP, **applied before auth**. 429 body `{"error":"Please wait a moment before another Garden action."}` (`api/garden.ts:8`).
- No transport → `503 {"error":"Account Gardens are not available yet."}`. Failed auth → `401 {"error":"Sign in to open your Garden."}`.
- Any query string → `400 {"error":"Unexpected Garden parameters."}`.
- POST body: `GardenCommandSchema` (`shared/garden.ts:3-12`) = `{requestId:uuid, revision:int≥0, action, id?:string≤40, position?:{x:0..1448,y:0..1086}}` (strict).
  - `action` ∈ `check-in, profile-reward, connection-reward, keep-in-touch, build, remove, geode, reset, move, undo`.
  - `id` is required exactly when action ∈ {build, remove, move}.
  - `position` is required exactly when action = move.
  - Invalid → `400 {"error":"Invalid Garden action."}`.
- GET calls `garden_account(null)`. POST calls `garden_account(command)`. Rules in §3.7.
- Error mapping (`api/garden.ts:24-31`):
  - GR409 → `409 "Your Garden changed. Refresh it before trying again."`
  - GR400/22023 → `400 "This Garden action is not available. Check your balance and rewards."`
  - GR429 → `429 "Please wait a moment before another Garden action."`
  - 28000/42501 → `403 "Sign in with a confirmed account to use your Garden."` (this includes the adult and email-confirmation gates)
  - other → `503 "Could not confirm your Garden. Refresh before trying again."`
  - A response failing `GardenResponseSchema` → 502 with the same 503 text. A thrown error → 503.
- 200: `GardenResponseSchema` (`shared/garden.ts:14-29`):
  ```
  { revision:int, canUndo:bool,
    community:{ balance:int 0..1e6, owned:string[], earnedChapters:[] (always), geodeUnlocks:string[],
                positions:{[id]:{x,y}}, purchaseCosts:{[id]:int}, freshStart:true (always) },
    rewards:{ day:"YYYY-MM-DD", nextCheckIn:"YYYY-MM-DDT00:00:00Z", checkedIn, weekDays:0..7, weeklyBonus,
              profileClaimed, profileEligible, weekStart:"YYYY-MM-DD", checkInDays:"YYYY-MM-DD"[≤7],
              social:{connectionsClaimed:0..2, connectionAvailable, keepInTouchClaimed, keepInTouchAvailable} } }
  ```
- **GET has side effects:** it initializes the wallet (balance 300) and the `welcome` ledger row.
- Frontend: `src/features/garden/state.ts:47` (`requestGarden`). Calls come from `refreshGarden` (`:74`), `earn` (`:105-107`, which does a GET and then a POST with that revision) and `dispatch` (`:125-137`). `useGarden` is also used by `src/ui/ProfileCustomization.tsx:63`.

### U1 POST /api/usage/heartbeat; U2 POST /api/usage/profile-open
- Auth: bearer → `getUser`. Successful token→id pairs are memoized for 60 s (up to 5000 entries, oldest evicted first) (`api/usage.ts:64-78, 98-115`).
  - Missing token → `401 {"error":"Sign in required."}`
  - Invalid token → `401 {"error":"Sign in again."}`
  - `getUser` threw → `503 {"error":"Could not verify your session. Try again."}`
  - No client → `503 {"error":"Usage tracking is not available right now."}`
- Per-user rate limits (keyed by userId): heartbeat 12/min, profile-open 300/h. 429 body `{"error":"Too many requests. Slow down."}`.
- 204 empty on success. On an RPC error → `503 {"error":"Not recorded."}`.
- No body is expected and the body is ignored.
- Frontend:
  - heartbeat: `src/features/usage/tracker.ts:21`. It beats every 30 s while the page is visible, skips when `navigator.webdriver`, and is mounted at `src/mobile/App.tsx:56`.
  - profile-open: `tracker.ts:37` ← `src/ui/Discover.tsx:135`.

### U3 GET /api/usage/summary (public)
- No auth. IP rate limit 60/min (429 `{"error":"Too many requests."}`). The result is cached in-process for 30 s with single-flight loading (`api/usage.ts:80-88,148-160`).
- 200 `PublicSummarySchema` (`api/usage.ts:20-33`): `{generatedAt:string, totalUsers, onlineNow, activeToday, active7d, active30d, minutesTotal, profileOpensTotal, messagesTotal, messages24h, messages7d, series:[{day,activeUsers,minutes,profileOpens}]×30}`.
- Error → `503 {"error":"Usage tracking is not available right now."}`.
- Frontend: `src/web/Dashboard.tsx:223`.

### U4 GET /api/usage/me
- The token is verified fresh (no memo). Per-user 60/min.
- 200 `MyStatsSchema`: `{minutesUsed, daysActive, profileOpens, messagesSent, messagesReceived, lastSeen:string|null, series:[{day,minutes,profileOpens}]×30}`. Error → 503.
- Frontend: `Dashboard.tsx:97`.

### U5 GET /api/usage/admin/users; U6 GET /api/usage/admin/photo/:id
- **Admin definition:** the verified user id (lower-cased) is in env `DASHBOARD_ADMIN_USER_IDS`, a comma-separated UUID list validated in `api/env.ts:24`. Fail closed: an empty list means nobody is an admin. Not an admin → `403 {"error":"This account does not have dashboard access."}` (`api/usage.ts:117-124`, `api/index.ts:65`). There is no DB role or flag.
- U5: per-user 60/min; 15 s cache; 200 `{users: AdminUser[]}` (`api/usage.ts:34-48`) = `{id, username, displayName, avatarUrl|null, joinedAt, lastSeen|null, online, minutesUsed, daysActive, profileOpens, messagesSent, messagesReceived, hasUploadedPhoto}`. Error → 503.
- U6:
  - `id` must be a UUID, else `400 {"error":"Invalid user."}`.
  - No photo → `404 {"error":"No photo."}`.
  - Otherwise the primary JPEG is converted with sharp `autoOrient().resize(96,96,{fit:'cover'}).jpeg({quality:70})` (limitInputPixels 16M, 5 s timeout).
  - Headers: `Content-Type: image/jpeg`, `Cache-Control: private, max-age=300`, `nosniff`.
  - Any error → `503 {"error":"Photo unavailable."}`. Per-user limit 600/min.
- Frontend: `Dashboard.tsx:155` (users) and `Dashboard.tsx:66` (photo, raw fetch).

---

## 3. Business rules (from final SQL)

### 3.1 Account save (`save_account`, final = `M/20261116030000_progressive_onboarding.sql:27-71`)
Executed in one transaction; any failure rolls everything back.
1. `auth.uid()` must be present (28000). READ COMMITTED is required (25001).
2. Take a **global** advisory lock `profile-username-namespace`, then `account:<actor>`. Every account, identity or profile save in the system is serialized through this lock.
3. Document shape (22023 on violation):
   - Keys are exactly `profile, preferences, settings, completed` plus optional `initialTimeZone` (string).
   - `preferences` has exactly 4 keys:
     - `intents`: array ≤20 of strings, trimmed length 1..120, unique after trim;
     - `usual`: ≤4 of `Mornings|Afternoons|Evenings|Weekends`;
     - `distance` ∈ `'',Nearby,5 miles,10 miles`;
     - `group` ∈ `'',One-on-one,Small groups,Either`.
   - `settings`: exactly 4 boolean keys (`notifications`, `availability`, `discoverable`, `location`).
   - `completed`: array `[0..n-1]`, n≤4.
4. Progression rule:
   - `old_n` = the length of `reconciliation_chapters` on the **currently stored** account;
   - `completed_now` = `reconciliation_chapters(submitted profile, submitted prefs)`;
   - reject (22023) if `n > old_n+1` or `len(completed_now) < max(n, old_n)`. A save can never lose a completed chapter.
5. Identity write (`reconciliation_identity_write` → `username_policy_identity_write`, the original 20261018 `save_account_profile`):
   - Username policy (`M/20261119050000_username_normalization.sql:29-49`):
     - `raw = btrim(username)`; `current` = the stored `account_profiles.username`, else `profiles.username`.
     - If `current = raw` exactly, the name is passed through unchanged, so legacy mixed-case names are allowed.
     - Otherwise `normal = lower(raw)` must be non-empty and contain no whitespace (22023). It must not collide case-insensitively with **any other** row in `account_profiles` or `profiles` (23505). It is stored lower-cased.
   - Identity validation (`valid_account_identity`, `M/20261018160000…:101-126`):
     - exactly the 4 keys;
     - `username` trimmed 1..80; `display_name` trimmed 1..120;
     - `bio` string ≤1000 or null;
     - `avatar_url` null or https: ≤2048, no whitespace, host regex `[a-z0-9]([a-z0-9.-]*[a-z0-9])?`, last label `^[a-z]([a-z0-9-]*[a-z0-9])?$`, port ≤65535.
   - Then lock `account-profile:<actor>` and the `profiles` row FOR UPDATE. An exact `profiles.username` collision with another id → 23505.
   - Upsert `account_profiles` (username and display_name btrimmed; bio and avatar raw; `updated_at=now()`).
   - Update the identity columns of an existing `profiles` row only.
6. Profile write (`reconciliation_profile_write` wrapper → `interest_policy_profile_write`, the original 20261018 `save_matchmaking_profile`):
   - `valid_profile_interests(interests, require_minimum=false)` (final `M/20261101000000_one_interest_minimum.sql:7-18`): ≤5 strings, trimmed 1..120, unique after trim, ≤2 custom (custom = not in `Coffee,Art,Music,Outdoors,Food,Gaming,Photography,Movies,Fitness,Study,Sports`, compared case-sensitively after btrim).
   - Then full validation (`M/20261018160000…:216-296`):
     - exactly 8 keys;
     - names trimmed of whitespace (regex `^\s+|\s+$`);
     - `location_city` trimmed ≤120;
     - `birthdate` `YYYY-MM-DD` that round-trips as a real date;
     - avatar rules as above;
     - interests ≤30, unique after trim;
     - availability ≤56 windows: `dow` an integer 0..6; times `HH:MM:SS` (00-23) or `24:00:00`; start<end; no overlaps within the same dow.
   - Username: if an `account_profiles` row exists, its username is used (identity wins). An exact collision in `account_profiles` → 23505.
   - Upsert `profiles(id,username,display_name,bio,birthdate,location_city,avatar_url)`.
   - `user_interests`: delete labels no longer present and insert new (trimmed) labels. Existing rows keep their `created_at`/embedding.
   - `availability`: delete all rows, then insert.
7. Upsert `account_settings(preferences, settings, completed = completed_now, updated_at=now())`. The **server-computed** chapters are stored, not the client's.
8. If `old_n<4`, `len(completed_now)=4`, and `initialTimeZone` is ≤100 chars, is `UTC` or contains `/`, and exists in `pg_timezone_names`: `INSERT matching_private.scoring_settings(user_id,revision=1,time_zone,show_availability=false) ON CONFLICT DO NOTHING`. This is a cross-domain write.
9. Return `get_account()`.

`reconciliation_chapters(p, prefs)` (final `M/20261116030000…:6-25`):
| Condition (in order) | Result |
|---|---|
| p null | `[]` |
| identity part of p invalid per `valid_account_identity` | `[]` |
| `birthdate` is a valid round-tripping `YYYY-MM-DD` | `[0,1,2,3]` (complete; the "basic profile") |
| interests fail `valid_profile_interests(…, true)` (needs ≥1) | `[0]` |
| `prefs.intents` not an array or empty | `[0,1]` |
| else | `[0,1,2]` |

The TypeScript mirror is `completedAccountChapters` (`shared/account.ts:36-42`). `hasBasicProfile` = trimmed display_name, trimmed username and a truthy birthdate.
Legacy clients (no header) get `legacyAccountChapters` (`shared/account.ts:23-29`), which works like this:
- no profile → `[]`;
- interests problem → `[0]`;
- no intents → `[0,1]`;
- missing distance or group, or not `ReadyPreferencesSchema` (interests ok, birthdate, non-empty city, ≥1 window) → `[0,1,2]`;
- else `[0,1,2,3]`.

### 3.2 18+ rule
- `dating_adult_on(dob, as_of)` (`PP:1463-1469`): false if either date is null, infinite, outside year 0001..9999, or `dob > as_of`. Otherwise age = year difference − 1 when `MMDD(as_of) < MMDD(dob)`, and the result is `age >= 18`. A 29 Feb birthday therefore turns 18 on 1 March in non-leap years.
- **Write gate**: trigger `adult_birthdate_guard`, BEFORE INSERT or UPDATE OF birthdate on `profiles` (`M/20261113000000_adult_only_release.sql:6-18`):
  - A non-null birthdate must be adult as of the **UTC** date, else 22023 → HTTP 400.
  - **Birthdate is immutable once set** for user-context writes: an UPDATE where the old value is non-null, the new value is distinct (including null), and `auth.uid()` is not null → 22023 ("Contact support"). Admin and service writes are exempt.
- Garden gate: the profile birthdate must be adult as of the UTC date, else 42501 → 403.
- Discovery predicates in other domains use the **America/New_York** date (`dating_campus_date`) with the same function or `age()` between 18 and 99.

### 3.3 Username uniqueness and normalization (summary)
- API rule for new or changed names: `trim().toLowerCase()` must match `/^[a-z0-9._]{3,30}$/` (`shared/username.ts:3-12`).
- DB rule: case-insensitive unique across **both** `account_profiles` and `profiles` (unique indexes on `lower(username)` in each, plus a plain `unique(username)` in each), checked in code against the other table too.
- Unchanged legacy names are allowed even when mixed-case or containing spaces; the read schemas allow 1..80 chars.

### 3.4 Photo gallery
- Storage: one `photo_private.photos` row per user. The primary photo is in `jpeg` and slots 2..4 are in `extra_jpegs` (≤3). Constraint: `jpeg is not null or extra_jpegs = '{}'`.
- **One revision** counter covers the whole photo resource (legacy single photo and gallery). It starts at 0 (no row) and is incremented by every successful write except captions.
- `edit_profile_photo_gallery` (`M/20261116030100…:43-129`):
  1. Strict per-action key sets. `position`/`toPosition` must be the JSON numbers 1..4. `expectedRevision` is 0..2^53-2.
  2. Take the advisory lock, then the row FOR UPDATE.
  3. Replay by requestId: a different fingerprint or a revision ≠ the recorded revision → PH409; otherwise return the current state.
  4. A revision ≠ expected → PH409.
  5. `images = [jpeg, ...extra_jpegs]`.
     - **append**: ≥4 images → PH409 "Gallery is full". Upload quota (§PH2: 5/h, 20/24 h, shared with single-photo uploads) → PH429. The image must pass `valid_jpeg` (22023). It is appended at the end.
     - **remove**: position > count → PH409. The image is removed and the rest shift left.
     - **move**: more than 40 `move` requests in the last hour → PH429. `toPosition > count` or `toPosition = position` → 22023. The image is spliced out and reinserted at `toPosition`.
  6. Upsert `(revision=expected+1, jpeg=images[1], extra_jpegs=images[2:4], updated_at)`. Log `requests(has_photo = action='append', gallery_action=action)`.
- Captions (`M/20261116050000…:8-40`): keyed by `(user_id, sha256(image bytes))`, 1..40 chars, trimmed, no control characters. A caption follows its image through moves.
  - Trigger `prune_photo_captions`, AFTER UPDATE OF jpeg/extra_jpegs or DELETE on `photos`: deletes captions whose sha no longer matches any slot. Replacing an image therefore clears its caption.
- The ≤4 limit is `profilePhotoLimit` (`shared/profile-photo.ts:9`).

### 3.5 Photo processing (sharp) — `sanitizeProfilePhoto` (`api/profile-photo.ts:28-42`)
- Input must be 12 B..5 MiB. Magic bytes must be JPEG `FF D8 FF`, PNG signature, or `RIFF….WEBP`. Otherwise `400 "Choose a JPEG, PNG or WebP photo up to 5 MB."` / `"Choose a still JPEG, PNG or WebP photo."`.
- Pipeline:
  - `sharp(input,{limitInputPixels:16e6, failOn:'error', animated:false}).timeout(5s)`;
  - the format must be jpeg/png/webp with a single page;
  - `autoOrient()`;
  - `resize({width:512,height:512,fit:'inside',withoutEnlargement:true})`;
  - `flatten({background:'#FAFBF7'})`;
  - `toColourspace('srgb')`;
  - `jpeg({quality:80, progressive:false})`. Metadata is stripped (sharp default).
  - Output >262144 bytes → failure.
  - Any failure → `400 "This photo could not be processed. Choose a still JPEG, PNG or WebP under 16 megapixels."`.
- Concurrency (`api/profile-photo.ts:8-25`):
  - at most 2 concurrent sharp jobs per process;
  - uploads (`wait=false`) fail immediately with `503 "Photo processing is busy. Try again shortly."`;
  - reads (`wait=true`) queue: ≤32 waiters, each with a 5 s timeout, then the same 503.
- **Reads re-encode stored bytes on every request.**
- DB acceptance (`photo_private.valid_jpeg`, `PP:1843-1875`): a strict baseline-JPEG envelope check.
  - Size is 32..262144 bytes and the data starts with SOI.
  - Only these markers are allowed: APP0 (exactly a 16-byte JFIF segment), DQT, DHT, SOF0 (8-bit, 1 or 3 components, 1..512×1..512, exactly one), and SOS (exactly one; RST/stuffing allowed inside the scan).
  - No other APPn, COM or progressive markers are allowed, and there must be no trailing data after EOI.
  - The rewrite must either keep producing this exact profile or relax the check deliberately.
- Usage admin thumbnail: 96×96 cover, quality 70 (§U6).

### 3.6 Photo / profile audience predicate (who may see another person's photo, showcase, prompts, captions)
`photo_private.audience(viewer, owner)` (final `M/20261028000200_friends_discovery.sql:164-169`) is true when `viewer = owner`, or when `safety_pair_allowed(viewer,owner)` (no block in either direction) AND any one of these holds:
- `social_private.profile_audience(viewer,owner)`, an existing connection or conversation audience from the social domain;
- `friends_private.pair_allowed(viewer,owner)`, mutual Friends discovery eligibility with filters and location;
- `owner ∈ dating_private.ranking(viewer)`, a current Dating candidate.

The lock helper `lock_audience` takes pair locks from the friends and dating domains. This predicate is owned by other domains. The rewrite must call the equivalent service rather than duplicate it.

### 3.7 Garden economy (`garden_account`; chain: public wrapper adult gate `M/20261113000000:26-34` → social wrapper `M/20261105010000:87-139` → base `account_v1` = `M/20261105000000:35-140`)
Gates, in order:
1. Adult gate: there must be a `profiles` row whose birthdate is adult on the UTC date, else 42501.
2. `auth.uid()` non-null and JWT `is_anonymous` not true, else 28000.
3. `auth.users.email_confirmed_at` not null, else 42501.

Initialization (every call, GET included):
- `INSERT wallets(owner) ON CONFLICT DO NOTHING`, with defaults balance 300, revision 0;
- lock the wallet row FOR UPDATE, which serializes all Garden activity for the owner;
- `INSERT ledger(owner,'welcome',300) ON CONFLICT DO NOTHING`.

`profileEligible` = `get_account().completed == [0,1,2,3]`, i.e. valid identity plus a valid birthdate.

Command validation (base):
- Required keys: `action, requestId, revision`. Allowed extras: `id, position`.
- `revision` must be a JSON number matching `^[0-9]{1,9}$`.
- `id` is present iff action ∈ {build, remove, move}; `position` is present iff action = move.
- `requestId` must cast to a UUID.
- Violations → 22023.

Idempotency and concurrency:
- If `receipts(owner,requestId)` exists:
  - the stored command must equal the new one exactly (jsonb equality), else GR409;
  - the action is then **not** re-executed and the **current** state is returned. The revision is not checked on replay.
- New request:
  - `revision` ≠ `wallet.revision` → GR409;
  - receipts created in the last minute ≥60 → GR429.

Constants and dates: "today" is the UTC date. The week starts on Monday (`date_trunc('week')` in UTC).

| Action | Rule | Ledger key / amount |
|---|---|---|
| (init) | first call | `welcome` +300 (balance default 300) |
| `check-in` | +20 once per UTC day. Then if the number of `daily:*` keys in the current week is ≥5, +50 once per week. A repeat call the same day succeeds with +0 but still consumes the receipt and bumps the revision. | `daily:YYYY-MM-DD` 20; `weekly:<monday>` 50 |
| `profile-reward` | requires `profileEligible` (else GR400); +100 once ever | `profile` 100 |
| `connection-reward` | <2 `connection:*` rewards since this week's Monday 00:00 UTC (else GR400); a server-picked eligible peer (below) exists (else GR400); +30; balance+30 ≤1e6 | `connection:<peerId>` 30 (once per peer, ever) |
| `keep-in-touch` | `touch:<monday>` must not exist (else GR400); a returning-eligible peer is required; +20 | `touch:<monday>` 20 |
| `build` | item exists in the catalog, not already owned, if it is a geode it must be unlocked, balance ≥ cost; otherwise GR400. Deduct the cost, append to `owned`, record `costs[id]=cost`. | `action:<requestId>` −cost |
| `remove` | item must be owned (GR400); refund `costs[id]`; remove it from owned, costs and positions | `action:<requestId>` +refund |
| `geode` | balance ≥300 (GR400). Pick a random catalog geode not yet in `unlocks` (none left → GR400). −300, append to `unlocks`, **clear the undo stack**. | `action:<requestId>` −300 |
| `reset` | refund the sum of `costs`; clear owned, costs and positions. Unlocks are kept, and placing an unlocked geode costs 0. | `action:<requestId>` +sum |
| `move` | `id='pebble'` is always allowed; otherwise the item must be movable and owned (GR400). Position is `{x 0..1448, y 0..1086}` numbers only (22023). Sets `positions[id]`. | none |
| `undo` | stack empty → GR400. Pop the last snapshot `{owned,positions,costs}`. `balance + Σcurrent costs − Σsnapshot costs` must be ≥0 (GR400), and becomes the new balance. Earnings are never undone. | `action:<requestId>` ±delta |

After every executed command:
- If the action ∈ {build, remove, reset, move} and `{owned,positions,costs}` changed, push the pre-image onto `undo`, which is capped at 20 (oldest dropped).
- Balance >1,000,000 → GR400.
- For actions other than check-in and profile-reward, write `action:<requestId>` when the balance changed.
- Insert the receipt, increment `revision` by 1, and persist.
- Social actions (handled in the wrapper) insert their ledger row, add the payout to the balance, bump the revision and insert the receipt. They do **not** create an undo entry.

Social eligibility (`garden_private.social_candidates(actor, returning)`, UUID messaging branch, `M/20261105010000:11-48`). A peer qualifies when all of the following hold:
- an accepted connection with no revoked-connection marker;
- both `auth.users` have email confirmed and `created_at ≤ now−7d`;
- a direct conversation `source_key='direct:<user_a>:<user_b>'` exists and both participants are active (`left_at` null);
- `social_private.contact_allowed` is true;
- **initial** (connection-reward): no `connection:<peer>` key yet, and the counting window starts at `max(accepted/created, both joined_at, now−30d)`;
- **returning** (keep-in-touch): a `connection:<peer>` key exists that is ≥7 days old, and the window starts at `max(this Monday 00:00 UTC, that reward + 7d)`;
- messages count only with `seq > max(joined_after_seq)`;
- within the window there are ≥2 distinct UTC days on which **both** parties sent messages, and each party's own messages in those days span ≥24 h (`max(last) − min(first)`).

The peer with the lowest id is chosen. The pair is then locked with `social_private.lock_pair` and eligibility is re-checked.

Response computation is in §G1. `weekDays` is the count of `daily:` keys in the current week. `checkInDays` is that list of dates, sorted.
- `connectionAvailable` = `connectionsClaimed < 2` and an initial candidate exists.
- `keepInTouchAvailable` = `touch` not claimed and a returning candidate exists.

Catalog (`garden_private.catalog`: id, cost, movable, geode) — static seed data:
`flowers 10, bench 15, lanterns 20, picnic 25, bridge 30, garden 40, cafe 55, stage 70, cottage 90, hall 120, cave 150, garnet/sapphire/emerald/citrine 300` (movable); `river 80, tree-cluster 60, walkway 45, flower-meadow 25, shrubs 30, rock-formation 35, grass-detail 20` (not movable); geodes `amethyst, rose-quartz, aquamarine, pyrite` (cost 0, movable, geode=true). Sources: `M/20261105000000:8-13`, `M/20261113010000_garden_cave.sql`.

### 3.8 Usage tracking (`M/20261125000000_usage_dashboard.sql`, `M/20261125000100_usage_my_stats.sql`)
- All days are **UTC** dates. The RPCs are service_role-only and take `actor_in` from the API.
- **Heartbeat** (`:43-65`):
  - Lock the `presence` row.
  - No row → insert `presence(last_beat=now)` and `daily(user,today)` with 0 seconds; done.
  - `elapsed = floor(now − last_beat)` in seconds. If `elapsed < 10`, ignore it (no update).
  - Otherwise `credit = elapsed` if ≤65, else 15 (a new session). Set `last_beat=now`, and upsert `daily.seconds = least(86400, seconds+credit)`.
- **Profile open**: upsert `daily.profile_opens += 1` for today.
- **Online** = `last_beat ≥ now − 2 min`. **Active** on a day = `daily.seconds > 0`. Minutes = `floor(Σseconds/60)`.
- **Public summary** (`:77-110`):
  - `totalUsers` = count of `account_profiles`; `onlineNow`;
  - `activeToday`, `active7d` (day ≥ today−6), `active30d` (day ≥ today−29);
  - `minutesTotal`, `profileOpensTotal`;
  - `messagesTotal`, `messages24h` and `messages7d`, which count **all** `public.messages` rows;
  - `series`: 30 days (today−29..today), each `{day, activeUsers (seconds>0), minutes, profileOpens}`.
- **Admin users** (`:114-157`): one row per `account_profiles` row.
  - `joinedAt = account_profiles.created_at`; `lastSeen = presence.last_beat`; `daysActive` = days with seconds>0.
  - `messagesSent` = all messages with `sender_id = user`.
  - `messagesReceived` = messages in the conversations the user participates in, where `seq > joined_after_seq`, the sender ≠ the user, and the message was created before `left_at` (if set).
  - `hasUploadedPhoto` = the primary jpeg is non-null.
  - Sorted by lastSeen descending (nulls last), then displayName.
- **My stats** uses the same definitions for one user, with a 30-day series `{day, minutes, profileOpens}`. `lastSeen` is null if the user never sent a heartbeat.
- Timestamps are serialized as Postgres jsonb timestamptz strings (e.g. `2026-12-13T10:00:00.123456+00:00`); `day` is `YYYY-MM-DD`.

---

## 4. Triggers, scheduled jobs, coupling

### 4.1 Triggers that this domain depends on
| Trigger | Table | Effect | Source |
|---|---|---|---|
| `account_identity_projection` (BEFORE INSERT/UPDATE OF identity cols) | `profiles` | overwrites username/display_name/bio/avatar_url from `account_profiles` if a row exists, so `profiles` is a projection | `M/20261018160000:167-180` |
| `adult_birthdate_guard` | `profiles` | 18+ check and birthdate immutability (§3.2) | `M/20261113000000:6-18` |
| `trg_profiles_set_updated_at` | `profiles` | sets `updated_at` | `M/20260925000004_connection_logic.sql:2-16` |
| `trg_user_interests_embed` (BEFORE INSERT/UPDATE OF text) | `user_interests` | calls `get_gemini_embedding(text)` over HTTP with a 2 s timeout; on failure `embedding=NULL` | `M/20260925000002_embeddings.sql:67-79`, `PP:199-208` |
| `prune_photo_captions` (AFTER UPDATE OF jpeg,extra_jpegs / DELETE) | `photo_private.photos` | removes orphan captions | `M/20261116050000:26-40` |

There are no `auth.users` triggers (no auto-created profile on signup) and no cron jobs in this domain. The existing crons are for events, dining, map cache and active-friends expiry.
Unbounded growth: `photo_private.requests`, `garden_private.receipts`, `garden_private.ledger` and `usage_private.daily` are never pruned.

### 4.2 Other domains reading or writing these tables (keep them available as internal services/queries)
| Table / field | Reader / writer | Purpose |
|---|---|---|
| `account_settings.settings.discoverable` (via `detailed_settings_masters`) | `social_private.discoverable/legacy_discoverable/discovery_allowed`, `get_dating_runtime.globalDiscovery` | master discovery switch (`M/20261116030000:135-188,350-354`) |
| `account_settings.preferences` (intents, distance, group) | `social_private.legacy_discoverable` | legacy discoverability |
| `account_settings.settings.location` | `location_private` (google search locations) | device-assisted location allowed (`M/20261030000000:39,78`) |
| `account_settings`, `detailed_settings` FOR SHARE | `photo_private.lock_audience`, friends/dating pair locks | consistency fences |
| `detailed_settings.friendsDiscovery/datingDiscovery` (default true when no row) | `social_private.friends_discovery_enabled`, `dating_discovery_enabled` | per-mode opt-out |
| `detailed_settings.messages/plans/matches` | **nobody server-side** (push does not consult them) | see §6 |
| `profile_details.facts` + `profile_customization.audiences` | `matching_private.discovery_details(viewer,target,mode)` → `project_friends_candidates`, `project_dating_candidate` | public details are shown only if `visibility.X` is true and the audience ∈ (both, mode) (`M/20261116040000:124-165`) |
| `profile_customization.datingBio` | `project_dating_candidate`, `find_dating_candidate` | the Dating card bio = datingBio ?? profiles.bio (`M/20261116050000:210-219`) |
| `photo_private.photos` | `social_private.matching_profile_ready` (**a primary photo is required for modern discovery**), discovery/dating projections (`photoRevision` = revision if jpeg else 0; `avatar` = `avatar_url` only when there is no photos row), usage admin | `M/20261116030000:129-133`, `M/20261029000000:64-65` |
| `garden_private.wallets.owned`, `catalog` | `profile_garden_item_owned` (customization/showcase) | showcase item |
| `profiles`, `user_interests`, `availability` | every matching, discovery, active-friends, event-group and search-location function | identity, age, city, interests, schedule |
| `account_profiles` | usage dashboard | user list and totals |
| `matching_private.scoring_settings` | **written** by `save_account` | initial time zone |
| `messages`, `conversation_participants`, `connections`, `conversations` | **read** by garden social rewards and usage | messaging domain |
| `auth.users` (`is_anonymous`, `email_confirmed_at`, `created_at`, `deleted_at`, `banned_until`) | garden, photo actor, discovery | auth domain |

---

## 5. Data model (final state)

All tables have RLS enabled with browser roles revoked. The only browser SELECT policies are own-row reads on `account_settings` and `account_profiles`, and the frontend does not use them (no `supabase.from()` calls in `src/`). **M** = user data that must be migrated from production.

### public.account_profiles — M (canonical identity)
| Column | Type | Constraints / default |
|---|---|---|
| id | uuid | PK, FK auth.users ON DELETE CASCADE |
| username | text | NOT NULL, UNIQUE; unique index `lower(username)` |
| display_name | text | NOT NULL |
| bio | text | null |
| avatar_url | text | null |
| created_at | timestamptz | NOT NULL default now() |
| updated_at | timestamptz | NOT NULL default now() |
CHECK `account_identity_valid` = `valid_account_identity(...)` (§3.1). Source: `M/20261018160000:129-139`, `M/20261119050000:23`.

### public.profiles — M (legacy and matching projection; owned jointly with matching)
`id uuid PK FK auth.users CASCADE; username text UNIQUE NOT NULL (+ lower() unique idx); display_name text NOT NULL; bio text; birthdate date; location_city text; latitude double precision; longitude double precision; avatar_url text; is_active boolean default true; last_seen_at timestamptz; created_at timestamptz default now(); updated_at timestamptz default now()`. Index `(latitude,longitude)`. Rows may exist with no `account_profiles` row (legacy). Source: `M/20260925000000_init_schema.sql:12-28`.

### public.user_interests — M
`id bigint identity PK; profile_id uuid FK profiles CASCADE; text text NOT NULL CHECK length(trim(text))>0; embedding double precision[]; created_at timestamptz default now(); UNIQUE(profile_id,text)`. Index on `profile_id`. (`init_schema.sql:33-42`)

### public.availability — M
`id bigint identity PK; profile_id uuid FK profiles CASCADE; dow int NOT NULL CHECK 0..6; start_time time NOT NULL; end_time time NOT NULL; created_at timestamptz default now(); CHECK start_time<end_time`. Indexes on `profile_id` and `dow`. (`init_schema.sql:48-59`) The value `24:00:00` is a legal `time`.

### public.account_settings — M
| Column | Type | Notes |
|---|---|---|
| user_id | uuid | PK FK auth.users CASCADE |
| preferences | jsonb NOT NULL | CHECK `account_preferences_choices`: distance ∈ ('',Nearby,5 miles,10 miles) and group ∈ ('',One-on-one,Small groups,Either) (`PP:77-80`) |
| settings | jsonb NOT NULL | `{notifications,availability,discoverable,location}` booleans (shape enforced only by the RPC) |
| completed | jsonb NOT NULL default '[]' | written, never read |
| updated_at | timestamptz NOT NULL default now() | |

### public.profile_details — M
`user_id uuid PK FK auth.users CASCADE; revision bigint NOT NULL default 0 CHECK 0..2^53-1; facts jsonb NOT NULL CHECK valid_profile_facts(facts)` (`PP:301-305`).

### public.detailed_settings — M
`user_id uuid PK FK auth.users CASCADE; revision bigint NOT NULL CHECK 1..2^53-1; settings jsonb NOT NULL CHECK valid_detailed_settings` (5 booleans exactly) (`PP:408-412`).

### public.profile_customization — M
`user_id uuid PK FK auth.users CASCADE; revision bigint NOT NULL default 0 CHECK 0..2^53-1; customization jsonb NOT NULL CHECK valid_profile_customization; updated_at timestamptz NOT NULL default now()` (`M/20261116040000:34-39`).

### photo_private.photos — M (binary)
`user_id uuid PK FK auth.users CASCADE; revision bigint NOT NULL CHECK 1..2^53-1; jpeg bytea NULL CHECK (null or valid_jpeg); updated_at timestamptz NOT NULL default statement_timestamp(); extra_jpegs bytea[] NOT NULL default '{}'`. CHECK `profile_photo_gallery_size`: `cardinality(extra_jpegs)≤3 and (jpeg not null or cardinality=0)`. The extra images are **not** individually checked by `valid_jpeg` at the column level; the RPC checks them. A row with `jpeg NULL` and revision>0 means "photo removed".

### photo_private.requests — migrate (idempotency, quotas; can be truncated to the last 24 h)
`user_id uuid FK auth.users CASCADE; request_id uuid; fingerprint bytea NOT NULL; revision bigint NOT NULL; has_photo boolean NOT NULL; created_at timestamptz NOT NULL default statement_timestamp(); gallery_action text NULL (append|move|remove)`. PK `(user_id,request_id)`.

### photo_private.captions — M
`user_id uuid FK auth.users CASCADE; image_sha bytea NOT NULL CHECK octet_length=32; caption text NOT NULL CHECK char_length 1..40, no [[:cntrl:]], = btrim; updated_at timestamptz NOT NULL default now()`. PK `(user_id,image_sha)`.

### garden_private.catalog — static seed (§3.7)
`id text PK; cost int NOT NULL CHECK ≥0; movable boolean NOT NULL; geode boolean NOT NULL default false`.

### garden_private.wallets — M
`owner uuid PK FK auth.users CASCADE; balance int NOT NULL default 300 CHECK 0..1000000; revision int NOT NULL default 0; owned jsonb default '[]' (ordered item ids); unlocks jsonb default '[]'; positions jsonb default '{}' ({id:{x,y}}); costs jsonb default '{}' ({id:paid}); undo jsonb default '[]' (≤20 snapshots {owned,positions,costs}); created_at timestamptz default now()`.

### garden_private.ledger — M (enforces once-only rewards)
`owner uuid FK wallets CASCADE; key text; amount int NOT NULL; created_at timestamptz NOT NULL default now()`. PK `(owner,key)`. Keys: `welcome`, `daily:<date>`, `weekly:<monday>`, `profile`, `connection:<peerUuid>`, `touch:<monday>`, `action:<requestUuid>`.

### garden_private.receipts — M (idempotency and per-minute throttling; old rows could be pruned, but a replay older than the pruning horizon would then re-execute)
`owner uuid FK wallets CASCADE; request_id uuid; command jsonb NOT NULL; created_at timestamptz default now()`. PK `(owner,request_id)`.

### usage_private.daily — M
`user_id uuid FK auth.users CASCADE; day date; seconds int NOT NULL default 0 CHECK 0..86400; profile_opens int NOT NULL default 0 CHECK ≥0`. PK `(user_id,day)`; index on `day`.

### usage_private.presence — M
`user_id uuid PK FK auth.users CASCADE; last_beat timestamptz NOT NULL`.

Written by this domain but owned elsewhere: `matching_private.scoring_settings(user_id, revision, time_zone, show_availability, …)`.

---

## 6. Open questions / ambiguities
1. **Auth tokens.** The frontend obtains bearer tokens from `supabase.auth.getSession()` (`src/auth/authorizedRequest.ts:17`). A Supabase-free backend still has to accept those JWTs, or the frontend must change. All `user.id` values are Supabase Auth UUIDs, and `is_anonymous`, `email_confirmed_at`, `banned_until` and `deleted_at` have to be carried over.
2. **`account_settings.completed` is dead data.** It is written (server-computed) but never read. Drop it, or keep it for parity?
3. **Notification categories** (`detailed_settings.messages/plans/matches`) are stored and masked but not enforced by the push dispatcher. Is that intended?
4. **Interest embeddings.** The `user_interests` insert trigger calls Gemini synchronously in the write transaction. Keep it, move it to async, or drop it? Embeddings are only used by the old matching functions.
5. **Global serialization.** Every account save takes the single advisory lock `profile-username-namespace`. A unique index on `lower(username)` plus a cross-table check would suffice, but a `profiles` row and an `account_profiles` row are both reserved per user, so a shared username table might be cleaner.
6. **Mixed time zones for the age check:** the write gate and Garden use the UTC date, discovery uses the America/New_York date. Around midnight this can disagree. Should the rewrite unify it?
7. **Garden GET mutates** (wallet init plus the welcome ledger). Must the rewrite keep "GET initializes"? The frontend relies on GET returning a wallet.
8. **Check-in replays.** A second `check-in` on the same day returns 200 with no award but still bumps the revision and consumes the per-minute receipt budget. Confirm that this is intended.
9. **Quota bucket sharing.** Gallery move/remove requests are logged with `has_photo=false` and therefore count against the "empty removal" quota of the legacy DELETE. This looks accidental.
10. **Legacy DELETE photo on a multi-photo gallery** returns 409 "Update Pebble…". The current frontend never calls DELETE; it is kept for installed clients.
11. **`avatar_url`** is never set by the photo flow, and discovery hides it whenever a photos row exists. Is it effectively deprecated?
12. **`profiles` without `account_profiles`** (legacy rows) behave differently in A1 (identity comes from `profiles`) and the username policy falls back to `profiles.username`. Should the migration backfill `account_profiles`?
13. **Usage auth** does not reject anonymous users, and the 60 s token memo means a revoked token can still record heartbeats for up to 60 s. The rate-limit store and the caches are per process, so they are not shared across replicas.
14. **Usage counts** include all messages (system, group, deleted?). The `messages` schema is owned by the messaging domain.
15. **`photo_private.requests`/`garden_private.receipts` retention** is undefined; the code assumes rows are never deleted.
16. The `updatedAt` string format (6 fractional digits, `Z`) is compared byte-for-byte by the client between the PUT response and the GET readback. It must be produced consistently.
17. **No usage tests exist** (`tests/unit` has none for `/api/usage`). Its contract is derived only from code.
18. Garden `social_candidates` has two branches (UUID and bigint messaging stores). Only the UUID branch is relevant if the rewrite targets the native store; confirm that.

## 7. Existing tests to port as contract tests
- Unit/API:
  - account: `tests/unit/api-account.test.ts`, `account-profile-api.test.ts`, `account-reconciliation-contract.test.ts`, `unified-account-readback.test.tsx`, `adult-admission.test.ts`
  - garden: `api-garden.test.ts`, `garden-*.test.ts`
  - details: `profile-details-{api,client,contracts}.test.ts`
  - settings: `detailed-settings-{api,client,contracts}.test.ts`
  - customization and photos: `profile-customization.test.ts`, `profile-photo-gallery-api.test.ts`, `profile-photo-processing.test.ts`, `profile-prompts.test.ts`
- SQL (`tests/integration/sql/`): `account-profile-matching.sql`, `adult-release.sql`, `detailed-settings.sql`, `garden-rewards.sql`, `matchmaking-profile.sql`, `photo-captions-prompts.sql`, `profile-customization.sql`, `profile-interest-limits.sql`, `profile-photo-gallery.sql`, `progressive-onboarding.sql`, `username-normalization.sql`.
- Node: `tests/integration/garden-economy.mjs`, `garden-social-rewards.mjs`.
