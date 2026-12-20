# QA areas

Each tester owns one area and checks it for bugs, UX, layout and accessibility at **390x844** (phone)
and **1280x860** (desktop) at minimum. Every tester uses only its own users, so testers can
run in parallel without changing each other's data. The lead creates every user below with the
helper's `createUser()`: password `password123`, email `<name>@example.com`, onboarding finished.

Relationships the lead sets up through the app before testing: alice–bob connected (chat with 2
messages), erin → alice pending request, carol–hank and carol–kim connected, frank–liam connected.

App: http://127.0.0.1:3002 (the signed-in app), web site http://127.0.0.1:3000. Local mail
viewer (Mailpit): http://127.0.0.1:8025.

## AUTH: sign-in, registration, onboarding, profile and settings

- Routes: `/login`, `/register`, `/forgot-password`, `/auth/confirm`, `/auth/reset`, `/auth/email-change`, `/onboarding`, `/profile`, `/settings`, `/logout`.
- Users: `grace` (existing account), plus new accounts `qa-auth-<n>@example.com` you register yourself (confirm via the mail viewer; `latestEmailLinks()` in the helper).
- Focus: sign-in, wrong password, unconfirmed address, confirmation email, password reset, onboarding, profile edits persist, settings switches persist, returnTo after sign-in, signed-out redirects.
- Limit: the routes that take a password allow **30 attempts per 5 minutes per address** for the whole machine, and the ones that send mail 20 an hour. The helper's `openAs()` counts against the first.

## MSG: messages and connections

- Routes: `/messages`, `/messages/chat?conversation=…`, the Messages tab dot, Connect/Accept/Decline.
- Users: `alice`, `bob`, `erin` (two browsers at once for real-time behaviour).
- Focus: request → accept → chat appears for both, sending/receiving, unread dots and "Read", live updates and typing, refresh mid-conversation, drafts on failure, very long messages, empty inbox, search, narrow screens with the keyboard, signed-out access.
- Read `known-issues.md` first; four messaging issues are already known.

## MATCH: matchmaking

- Routes: `/matchmaking` (Friends and Dating), its setup, preferences and search-area map, the candidate card and its Connect button, `/messages/requests`, `/activity`.
- Users: `carol`, `hank`, `kim`, `jack` (set up two of them with the same search area to get a candidate).
- Focus: setup (photo, interest, area), candidate card content, Connect → Cancel request → request shows up for the other person, Like back in Dating, empty and error states.

## EVENTS: events and event picks

- Routes: `/events`, `/events/:id`, web `/explore`, `/explore/:id`, the event picks tray in a direct chat.
- Users: `dave`, `iris` (connected, with a shared interest such as Sports, so their chat shows picks).
- Events come from SB Engaged, which the API syncs by itself; with no network the list is empty.
- Focus: list, filters, detail page, images and fallbacks, picks and sending one to the chat, empty and error states.

## HOME: home, community and the remaining pages

- Routes: the Garden (`/home`, `/community`), the web landing page `/` and policies (`/terms`, `/privacy`, `/cookies`), the usage dashboard `/dashboard` on the web site, plus an unknown URL for the 404 page.
- Users: `guest` (signed out) and `frank` (read-only: don't connect, message or change settings; MOBILE also uses frank).
- Focus: first visit, navigation to every main area, signed-out vs signed-in differences, animations with reduced motion. Artwork is intentional; only report broken or overlapping art.

## MOBILE: cross-cutting layout and accessibility

- Routes: every main route above.
- Users: `liam` (and `frank` read-only).
- Viewports: 320x568, 390x844, 768x1024, 1280x800, 1920x1080.
- Focus: horizontal overflow, content hidden behind the bottom nav or safe areas, tap targets under 44px, keyboard-only navigation and visible focus, labels on inputs and icon buttons, colour contrast, reduced motion.
