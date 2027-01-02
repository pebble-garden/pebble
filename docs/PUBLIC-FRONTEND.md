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

The landing page introduces the redesigned app with Pebble UI components and the launch colors,
set under `.site` in `web/landing.css` so the event and legal pages keep their own look. Its button
opens Google Play. The student and the events shown are made up: they call no API and
write no browser storage (`tests/unit/product-entry.test.tsx`, "landing examples never call APIs…").
The photos are public domain (CC0); `web/photos.ts` lists each one's source page.
The site makes no statistics, endorsement or live-presence claims.

**Before publishing the landing page,** confirm the live app does what it says: only students can
join, with a school email; people comment on a card to start a chat; and there is no Dating or
Garden. These describe the [launch design](DESIGN.md), which [is not all built](product/FEATURE-STATUS.md).
Also point the button at Pebble's own Google Play listing, and save the photos in the project: until
then they load from StockSnap and rawpixel, which see every visitor's IP address.

The event list's category and page live in the URL (`?category=`, `?page=`), so a filtered list can be linked.

## Legal content

All legal copy is in `frontend/src/features/public/legal-content.ts`, including the operator
(`legalPublication.operator`) and the contact address (`legalPublication.contactEmail`), which
the legal pages and the app's support links use. Open publication items are tracked in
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

Unit tests in `frontend/tests/unit/` cover the routes, the landing examples and the legal pages.
`.claude/skills/qa/scripts/screens.mjs` screenshots every public page at 1280×860 and at
phone width, light and dark, and `compare.mjs` compares two sets pixel by pixel.
