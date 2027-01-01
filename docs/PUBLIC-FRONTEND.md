# Public web site

The public site is the web build (`frontend/src/main.tsx` → `frontend/src/web/App.tsx`).
The app itself ships in the Android build (`frontend/src/mobile/main.tsx`); the site only
introduces it, lists events and carries the legal pages.

These routes describe the current build. See [the launch plan](UI-PLAN.md)
for the proposed signed-out event link and its privacy constraints.

## Routes

| Route | Screen |
| --- | --- |
| `/` | Landing (`web/Landing.tsx`, `web/landing.css`) |
| `/welcome` | Redirects to `/` |
| `/explore`, `/explore/:id` | Public event list and detail (`features/events/Events.tsx` with `publicView`) |
| `/dashboard` | Usage dashboard (`web/Dashboard.tsx`, loaded on demand): public totals, a signed-in person's own numbers, and per-person detail for administrators |
| `/terms`, `/privacy`, `/cookies`, `/delete-account`, `/child-safety` | Legal pages (`features/public/Legal.tsx`) |
| anything else | Redirects to `/` |

The landing page shows the Google Play link, an iOS "coming soon" badge and two previews,
`web/components/ProfilePreview.tsx` and `web/components/GardenPreview.tsx`. The previews use
local example data: they make no requests and write no browser storage
(`tests/unit/product-entry.test.tsx`, "landing previews remain ephemeral…"). The site makes no
statistics, endorsement or live-presence claims.

The event list's category and page live in the URL (`?category=`, `?page=`), so a filtered list can be linked.

## Legal content

All legal copy is in `frontend/src/features/public/legal-content.ts`, including the operator
(`legalPublication.operator`) and the contact address (`legalPublication.contactEmail`), which
the legal pages, the landing footer and the app's support links use. Open publication items are tracked in
`docs/LEGAL-HANDOFF.md`; no professional review or regulatory compliance is claimed.

## Browser storage

Read from the code. There are no analytics or advertising SDKs, no consent store, no
`sessionStorage` and no IndexedDB; the frontend never writes `document.cookie`.

| Storage | Set by | What it holds |
| --- | --- | --- |
| Cookie `pebble.session_token` | Better Auth (`backend/src/auth/auth.ts`, `cookiePrefix: 'pebble'`) | The browser session. HttpOnly; expires after 30 days, extended at most once a day while the session is used. Sign-out and password reset end it. |
| `localStorage` `pebble.session.token` | `frontend/src/auth/session-store.ts` | The Android app's session token, sent as `Authorization: Bearer`. Only the app's WebView has one; a browser uses the cookie. Removed on sign-out. |
| `localStorage` `pebble.session.changed` | `frontend/src/auth/session-store.ts` | A signal that tells this browser's other tabs the session changed. |
| `localStorage` `pebble.google.pending` | `frontend/src/auth/native-google.ts` | The Android app's Google sign-in verifier and return path, between leaving for Google and coming back. Removed when read. |
| `localStorage` `pebble.push.token` | `frontend/src/platform/push.ts` | The Android app's push-notification token. |
| `localStorage` `pebble.push.enabled.<userId>` | `frontend/src/platform/push.ts` | Whether this device has push notifications on for that account. |
| `localStorage` `pebble:event-picks-hidden:<userId>:<conversationId>` | `frontend/src/features/events/event-picks-state.ts` | That the event suggestions in a conversation were hidden. |
| `localStorage` `pebble:garden-history:v1:<userId>` | `frontend/src/features/garden/history.ts` | This device's recent daily Garden totals for the weekly view. |
| `localStorage` `pebble:account-garden:v1:<userId>` | `frontend/src/features/garden/state.ts` | A signal that tells other tabs to reload the Garden; nothing reads the value back. |

Message drafts stay in memory (`frontend/src/data/message-drafts.ts`). Device location is
asked for only when someone picks "current location" in the search-area picker
(`frontend/src/platform/location.ts`); the coordinates go to the API and are not stored in
the browser.

On the site, only signing in to `/dashboard` sets anything: the session cookie and the
`pebble.session.changed` signal. A guest's visit writes nothing.

## Verification

Unit tests in `frontend/tests/unit/` cover the routes, the previews and the legal pages.
`.claude/skills/qa/scripts/screens.mjs` screenshots every public page at 1280×860 and at
phone width, light and dark, and `compare.mjs` compares two sets pixel by pixel.
