# Pebble design system

## New direction in Storybook

Pebble is moving toward a sharp, sophisticated look. Use white surfaces,
near-black text and icons (`#19191B`), and DM Sans throughout. Reserve crimson
(`#990000`) for primary actions and active accents. Solid buttons darken to
`#6B000D` on hover. See the [palette and usage rules](../frontend/src/design/README.md#storybook-color-and-typography-preview).

[Preview the colors](../frontend/tests/design/snapshots/colors.png) or
[see the actions in context](../frontend/tests/design/snapshots/actions.png).
Run `pnpm storybook` to try the controls. The type scale is still under
discussion. The styles below describe the shipping app until the new direction
rolls out.

### Launch decisions (December 31, 2026)

These apply to the redesigned mobile app. Where they differ from a proposal or
from the shipping app described below, follow these. The [clickable prototype](../prototypes/pebble.html)
shows them with sample data.

| Area | Decision |
| --- | --- |
| Appearance | Launch in light only. Graphite is a later option, so do not add an appearance setting yet. |
| Audience | Pebble is for Stony Brook students only. New accounts need an `@stonybrook.edu` email. |
| Location | Leave location out. Do not show distance, a search area, a map or a location setting, and do not ask for device location. Setup is a profile photo and one picture of something the person loves. Friends preferences are age and friendship goal. Age is one slider with two handles from 18 to 40+, with the chosen range shown beside the label; 40+ means no upper limit. The handles stay at least two years apart. Goals are All, New friends, Study buddies and Activity partners, in an even 2×2 grid, each with an icon above its name. People can pick more than one. All stands alone: picking it clears the others, picking another clears it, and choosing all three, or none, switches back to All. Hometown is an optional profile detail and does not affect who people see. Events show a campus place. When Discover runs out, say “You’ve seen everyone for now” and link to Friends preferences and campus events; this replaces the “No profiles nearby” copy proposed below. |
| Dating | Leave Dating out for now. Discover shows Friends only, with no mode switch. Leave Dating out of setup, profile editing, preferences and Settings too. This is a design change: it does not call for deleting saved Dating data or services. |
| Garden | On hold. Leave out the Garden tab, building, items, Random Pebbles and check-ins, the Garden item on profiles, and the island artwork on sign-in. This is a design change: it does not call for deleting saved Garden data, balances or artwork. [The prototype with the Garden](../prototypes/pebble-with-garden.html) is kept for reference. |
| Pebbles | People earn Pebbles from interactions, and will spend them on boosts in the app. What boosts do is undecided, so show “Boosts are on the way” and no prices. Show the balance on Profile; tapping it opens a Pebbles page with the balance, boosts, how to earn and recent rewards. Each reward counts once per friend, so sending more requests or messages earns nothing extra. Proposed rewards, with placeholder amounts: a friend request is accepted (20), you have both written (30), they reply to an event you share (20), you chat again in a later week (20). Add each reward automatically and show it in the confirmation message. |
| Navigation | Use four tabs, in this order: Events, Discover, Messages and Profile. Events uses a one-color Wolfie head, drawn at 36px: the dark shapes of the athletics logo, without its red border. Wolfie is a Stony Brook trademark: get written permission from the Office of Marketing and Communications, or swap the icon, before launch. Discover keeps the compass icon. It shows no page title while a person is on screen; keep “Friends” as the heading for screen readers, and show it, with the Activity bell, on empty and paused screens. The bottom tabs are icons only, with no visible words; each keeps an accessible name, and Messages includes its unread count. The selected tab’s icon turns crimson; do not add a background or change the icon’s weight. The Profile tab shows the person’s own photo in a 28px circle, with a crimson ring when selected; use the person icon until they add a photo. This replaces the labels proposed below. |
| System bars | Keep every control and heading clear of the phone’s own bars: the status bar and Dynamic Island or camera hole at the top, and the home indicator or Android navigation buttons at the bottom. Backgrounds and photos run behind them. Use dark bar icons on light screens and light icons over a full-screen photo. Android’s back button closes an open sheet or photo first, then goes up a level, then returns to Discover. |
| Menus and pop-ups | Do not open menus from the bottom of the screen unless it is necessary. The phone’s own share screen is the one exception. Put each one where it belongs instead. **Short menus and filters** (block or report, chat options, event filters, Friends preferences) open next to the button that was tapped: below it, or above it when there is no room. Small preference boxes, such as Friends preferences, share one style: a title with a single “Done” at the top right, 24px outer corners, and controls in soft gray blocks with 12px corners that all line up. Use a pale crimson block with a crimson outline for the selected choice. Choices apply at once, so do not add an X or a large button at the bottom. **Confirmations and short notices** (block, remove, discard, delete account) open in the center, with the safe choice focused. **Longer forms and lists** (report, change email or password, add a prompt or event, setup) fill the screen. Nothing opens from the bottom today. Before adding a bottom sheet, say why none of these three work. This replaces the bottom-sheet guidance for the shipping app below. |
| Events and Food | The first tab holds both. A rounded switch, “Events” and “Food”, sits at the top left in place of a page title: a soft gray 44px track with a white pill behind the open one. The pill slides across in 280ms and the two pages slide together, side by side, in the same direction; with reduced motion, both change at once. Keep the page name as a heading for screen readers, and do not add a second row of tabs. Opening the tab always starts on Events. Events is a compact list grouped week by week, Monday to Sunday (“Next week”, then “Jan 11 to 17”), skipping empty weeks, with the same size row for each; do not give the first event a large card, so more events fit on screen. Beside the picture, each row has the title, then the time with a clock icon, the place with a pin icon, and the group organizing it with its small square logo (its first letter if it has none), each on its own line in gray with the icons lined up. Keep the group last, never above the title. Food is a sample layout for now: a large card, then places that are open now, then places opening later, each with its meal, hours and a few dishes. |
| Finding events | Two icons sit at the top right of Events: search and filter. Search replaces the Events and Food switch with a search box, so it takes no extra height, and narrows the list with every letter; each word can match a name, place, group, type, tag, day or description. Filters open in a box just under the top row, with an X on the left and a centered title. The box is only as tall as its contents, and grows and shrinks as rows open and close; when it reaches the bottom of the screen, the rows scroll and the button stays put. It has three rows: Date, Event types and Event tags. Each shows its current choice and opens in place. Date opens one month calendar, with a dot on days that have events: tap one day for that day, or two for a range. Do not use separate From and To fields. An event needs to match any chosen type and every chosen tag. Nothing changes until the crimson button at the bottom, which counts the results (“Show 7 events”); “Clear” sits beside it once something is chosen, and the X discards the changes. Search and filters work together. Active filters show on one line under the switch. |
| Event page | Hide the bottom tabs. Back and Share are soft gray square buttons at the top (Share uses a paper plane), with the title centered between them on the same row (22px, up to two lines), so no height is spent on a separate heading. Then, in order: a rounded picture, small photos of who is going with a count and “See all”, the date with a crimson calendar tile and “Add to calendar”, the place with a small map, the description, and the type and tags. “Who’s going” lists people under “Everyone” and “Friends”: you first, then friends, then others with their major and year. Leave out blocked people. Tapping a friend opens your chat. A white bar with rounded top corners stays at the bottom with one crimson “RSVP” pill, which opens the original listing; there is no separate listing link. When someone comes back to Pebble from a listing, ask “Did you RSVP?” in a centered box with the event’s picture, name and time, and two buttons: “Yes, I RSVPed” (crimson) and “Not yet”. Yes lists them first under “Who’s going”, marks the event “You’re going” in the events list, and turns the button into a pale crimson “You’re going” with a check; tapping that offers “View listing” and “I’m not going anymore”. Not yet changes nothing. Ask after each visit to a listing until they say yes; never ask at any other time. If Pebble was closed in between, ask the next time it opens. Pebble cannot see what happens on the organizer’s page, so only this answer counts someone as going; having the event on a profile does not. |
| Refreshing | Pull down at the top of Events, Food or Activity to refresh. Do not show a refresh button. An arrow turns crimson when letting go will refresh, then spins while it loads. Give keyboards and screen readers a “Refresh” button that is hidden until focused. |
| Sharing | Share on an event opens a small menu beside the button with three choices, in this order: “Copy link”, “Send to a friend” and “More options”. Send to a friend lists the people you chat with on Pebble, and picking one sends the event in your chat. More options opens the phone’s own share screen with the event’s name, picture and link; use the system share sheet on both iPhone and Android rather than building one. The prototype draws an Apple and a Samsung version to show this, with made-up app icons and a placeholder address (`pebble.example/e/…`). |
| Shared links | Anyone can open an event’s link without an account. They see the Pebble name, title, picture, date, place, how many people are going, the group, description and tags, and an RSVP button to the original listing. Show only the count: no names, photos or initials, and do not send them to the page at all. Do not ask people to sign in or join, and do not ask “Did you RSVP?” when they return. If the person is already signed in, the link opens the normal event page. |
| Keyboard | Keep the focused text box, and the button that sends it, above the phone’s keyboard. Hide the bottom tabs while typing. Opening a search box must not move the page: the keyboard slides over it, and the list and tabs stay exactly where they are until the first letter is typed. In a friend request, scroll the card up to make room; do not resize it. Use the number pad for birthdays and the email layout for email. Android’s back button closes the keyboard first. The prototype draws Apple and Samsung keyboards to show this; the app uses the phone’s own. |
| Wordmark | Keep it forest green, with the leaf and dot in their own colors. Show it on a light background. |
| Discover profile | Lead with the person, not their looks. The person’s name is the top of the page: name and age, major and class year on one line below, then the preferences button and a 64px photo bubble on the right. This header stays put while the page scrolls. Their cards come next and take the freed space, down to the floating action buttons. “About” starts below them. Below come About and an outlined card for work, hometown and languages. Do not show interests or shared free time. This replaces the 4:5 portrait proposed below. Preview on Profile uses the same layout. |
| Cards | Cards replace interests. Picture captions, prompt answers and event details all sit at the bottom left of the card; prompt answers use 34px text, 23px over 70 characters and 18px over 110, so the whole answer stays readable above the keyboard. People add up to 8, in any mix and order: pictures they upload with an optional caption of up to 80 characters, prompts they answer, and events they want to go to. Show one large card at a time at the full content width, in a row that swipes sideways. Do not let the next card show at the edge; the dots below say how many there are. A three-dot button at the card’s top right opens Block or report; it stays in place as the cards swipe. Size the card to fit between the name and the action buttons. Tapping a picture expands it to fill the screen; tapping an event opens it, and Back returns to the same card. Everyone needs at least one card. People edit them in Profile under “Your cards”, including events. |
| Discover photo | Show the one profile photo in a small circle at the top right. Tapping it expands the same picture smoothly to fill the screen, and closing shrinks it back. Keep the skip, undo and add-friend buttons on top of an expanded photo or card picture, in the same place as on the page. Skipping or sending a request slides the photo away to the next person. From a card picture, the request quotes that picture. Show no buttons on the person’s own photos in Preview. With reduced motion, open and close without the animation. Without a photo, show an initial that does not open. |
| Discover actions | Use two icon buttons with accessible names: an X to skip on the left and a crimson add-friend button on the right. Center them as a pair, 24px apart, floating above the tabs with no bar or line behind them; the page fades out underneath. After a skip, Undo appears to the left of the pair, which does not move. Do not use the words “Pass” and “Connect”. |
| Friend requests | A screen of its own, with the person’s name at the top. Show the card being answered at the same size as on Discover; never shrink, crop or stretch it. Below it put a small outlined comment box, one line that grows to about four, then two pills: a narrow gray X to cancel and a wide crimson “Send request”. As the keyboard opens, scroll the card up just enough to keep the comment box and pills above it; people can scroll back to see the rest. The add-friend button shows a compact row with the person’s photo, name, major and year instead of a card. The message is optional and is sent with the request. Once accepted, it is the first message in the conversation, with what it replied to above it. |

### Proposals for review

Use the Storybook toolbar to compare Light with [Graphite](../frontend/tests/design/snapshots/graphite.png)
and Rounded with Refined. Change one setting at a time. These are independent
experiments, and neither changes the installed app.

| Area | Proposed direction | Review question |
| --- | --- | --- |
| Contrast | Graphite canvas, raised gray surfaces, white text on solid crimson. Use brighter crimson for selected labels and keyboard focus. | Can you identify the selected interest and focus ring at a glance? |
| Type | Refined uses 30px/700 titles, 20px/600 headings and 16px body text. | Does a long profile name wrap cleanly on a small phone? |
| Spacing | Start with 16px page gutters, 8px between related controls and 24px between sections. Keep 44px minimum touch targets. | Are primary actions easy to reach on a 320px screen? |
| Shape and depth | Try 8px corners on controls, 12px on cards and 16px on sheets. Keep avatars circular. Use outlines on cards and shadows on overlays. | Can you distinguish a floating panel from a card? |
| Photos | Try a 4:5 inset portrait. Place the name over a bottom gradient and keep details below. | Is the name readable against both light and dark photos? |
| Navigation | Keep the five destinations and their labels. Pair the selected icon with a tinted background and stronger label weight. | Is the selected tab clear without relying on color? |
| Brand and Garden | Preserve wordmark proportions and original Garden pixels. Apply the palette to surrounding controls. | Does the artwork remain legible on graphite? |
| Copy | Use sentence case and name the action. For an empty result try “No profiles nearby” with “Change search area”. | Does the message explain what someone can do next? |

## Current frontend (prototype integration, October 30, 2026)

The finalized `Pebble-Garden-Asset-Work` prototype is the visual and interaction
reference. The real React frontend from `alt-frontend`, with reviewed browser fixes
from `wiring`, supplies the service-connected foundation. The standalone prototype
is read-only; do not copy its simulated data or replace React with its HTML.
Each screen lives with its stylesheet in `frontend/src/features/<area>/` (sign-in in
`frontend/src/auth/`, the app shell in `frontend/src/mobile/`).
[The design directory](../frontend/src/design/README.md) owns reusable React
components, tokens, shared styles and Storybook examples. Existing `ui/common` imports
remain available. Run `pnpm storybook` for the live catalog. The integrated
Garden renderer lives in `frontend/src/features/garden/`, with artwork in `frontend/public/garden/`.
Other frontend assets live in `frontend/public/pebble/`. The old prototype, design-system shell
and route screens are no longer the application entry. Web and mobile have separate entry points in `frontend/src/web/`
and `frontend/src/mobile/`. Web presents installation status and public events; mobile opens
login when signed out. This document supersedes their earlier design directions.
Product UI changes must follow it.

The public web landing page follows the supplied `Pebble-Landing-Page.html`
desktop composition: forest-green wordmark, split headline/profile hero, store
badges and an interactive marketing Garden. Its React implementation and scoped
styles live in `frontend/src/web/`. It has no Sign in link.
Google Play opens the general store until an app listing exists. The illustrated
profiles and ephemeral, single-selection Garden preview are examples, not live
accounts or saved account Garden state. Do not import the export's unrelated
application/loading styles or embedded image data. Mobile entry remains unchanged.

## Loading and media readiness

The mobile cold-start/session/initial-account gates use the rolling-Pebble design
from `Pebble-Loading-Page.html`, implemented in `frontend/src/ui/loading/`. The same static
markup/CSS is included in mobile HTML before JavaScript; public web HTML remains
unchanged. This is a real pending state, never a timed splash or a navigation
destination. Ready content replaces it immediately. After a prolonged wait, an
explicit reload link appears; no automatic authentication or mutation retries are
added. Cold startup has no Back button; the one in `Pebble-Loading-Page.html` only
returned to the prototype's own page.

Normal navigation retains the app shell. Unresolved Events, Discover, Messages,
requests/activity and profile/settings regions use matching skeleton layouts.
Cached content stays visible during background reads; skeletons never grant write
permissions or replace conflict/uncertain-save guidance. Image placeholders are
local to the image and end on load/decode or an error fallback. Garden keeps its
sky/island skeleton until required artwork has produced its first successful
canvas frame, with an explicit artwork-only retry on failure. Skeleton shapes are
decorative with one status per region. Reduced motion stops decorative animation.

## Visual direction

Keep the quiet, warm composition and floating pixel garden. The mobile app's
visual layer is `frontend/src/design/styles/mobile.css` and `frontend/src/mobile/navigation.css`
plus one `*.app.css` sheet beside each feature it styles. The mobile entry loads them last, and the
public web site does not use them. Layout and behaviour stay in the shared sheets that
`frontend/src/renderProduct.tsx` loads. Do not add another theme or CSS framework.

| Token | Value | Purpose |
| --- | --- | --- |
| `--background` | `#faf6f1` | Page canvas |
| `--surface` | `#fff` | Cards, fields, bars and sheets |
| `--surface-soft` | `#f2ebe3` | Segmented tracks and quiet fills |
| `--text-primary` | `#2a2421` | Main text |
| `--text-secondary` | `#6f645b` | Supporting text |
| `--action-primary` | `#9d503d` | Primary action token (terracotta) |
| `--action-soft` | `#f7e6de` | Selected tab pill, request and finish cards |
| `--events` | `#1f5a3f` | Events actions and shared interests |
| `--dating` | `#a8455f` | Dating mode and Dating decisions |
| `--border` | `#ebe2d8` | Field and divider boundaries |

Manrope sets headings and DM Sans sets body text. Both are bundled with the
mobile app through `@fontsource-variable`, with system fallbacks. Destination
titles share one 30px heavy style.

Surfaces are borderless cards with a soft shadow and 22px corners. Actions are
pills at least 48px tall (44px for small actions): filled for the primary
action, white with a hairline for secondary ones. Fields are 52px with 16px
corners and a terracotta focus ring. Selected chips are filled; segmented
controls are a soft track with a white thumb. Raster artwork stays crisp and
keeps its original aspect ratio; the Garden island also greets signed-out
screens when the display is tall enough.

Discover puts the title and search area on one row and the mode switch with
Filters and Activity (icons with accessible names) on the next. The photo fills
the screen above the decision buttons, and profile details follow as separate
cards, which Preview matches. Bottom tabs mark the current destination with a
pill behind its icon.

## Navigation and layout

Garden, Events, Discover, Messages and Profile are the primary destinations, in
that order. A fresh signed-in launch opens Discover. Resuming keeps the current screen. Discover defaults to Dating for eligible users, with Friends second; everyone else opens Friends. Discover is the center tab on mobile, as in the `Pebble-Garden-Asset-Work` prototype.
Activity is a supporting destination; account settings live within Profile. Desktop uses the alternate
frontend’s left navigation; at 800px and below it becomes bottom navigation.
Compact screens reach Activity from Messages and Settings through the Profile gear, without
an extra floating text toolbar over the page. Destination controls
are real links and expose accessible names and current-page state.

Profile and its settings sections use the focused 760px account layout of the
`Pebble-Garden-Asset-Work` prototype.
Profile opens with saved summaries, Preview, a Settings gear, and About you,
Interests & availability, and adult-only Dating details rows. Friends and adult-only
Dating preferences link to their real preference editors. The five existing account
settings categories live in `/profile?section=settings`; each category returns to
that hub. Editor sections follow the URL, including browser Back/Forward. Mobile
profile Save/Cancel stays above bottom navigation. Compact account dialogs use
full-screen sheets; short tasks (filters, safety, confirmations, member lists)
use content-sized bottom sheets with a drag handle; desktop retains centered
dialogs.

Direct Friends and Dating chats show up to three event picks in a tray under the
chat header. It tucks into a chip once both people are talking, disappears later
and reopens from ••• → Event ideas. A pick opens the full event as a deeper
screen; Send shares it as an event card.

Messages uses inbox/chat columns on desktop and a single selected pane on mobile.
The message history scrolls independently of its composer. Forms must fit 320px,
short screens, large text and the bottom safe area. Dialogs scroll internally and
support Escape, focus containment and focus return. Keep visible keyboard focus,
44px controls and reduced-motion behavior.

## Motion and touch feedback

Motion explains change; it never delays a confirmed result. Dialogs and sheets
lift or slide in and reverse on close. Tabs cross-fade; deeper screens slide in
from the right and back from the left. Pressed controls scale slightly. New
messages, newly placed Garden items, earned Pebbles and completed steps get a
short entrance. Discover decisions use the Pass and Connect buttons; the card
leaves in that direction. Swiping a Discover card only moves between its photos. Events, Food and Activity refresh by
pulling down, with no visible Refresh button. Confirmations use a brief toast; errors that
need a decision stay inline. Native builds add light haptics to key actions.
Conversations hide the bottom navigation. Text is at least 12px, except 11px
bottom-tab labels so they still fit at doubled system text. Settings
switches save as soon as they change. Reduced motion removes all decorative
movement.

## Direct actions

Email sign-in shows email and password together and submits once. Registration,
Google sign-in and recovery remain explicit choices. Changing an email clears
password drafts without moving between screens.

Choosing an event category or resetting it applies the choice and closes the
filter sheet. Tapping Discover's search-area label opens the map directly; saving
or canceling returns to Discover. Filters retain their separate entry point.
Friends interests and weekly availability and Dating details can be edited in
focused dialogs within the current task. Their saves still use
the canonical resources and retain revision checks and uncertain-write recovery.

Selecting a gallery photo uploads it immediately, with a pending preview and
explicit read-only reconciliation after an unconfirmed upload. Profile draft
photos and matching-setup photos remain staged until their labeled Save action.
Choosing a prompt opens its answer field immediately; the profile form saves it.
The profile-completion photo action opens the file picker directly. Garden's
illustrative friend islands link directly to Friends discovery. Accepting a
connection request from Activity opens its confirmed conversation.

Dating setup's final action is Save and start Dating, with the visibility change
explained beside it. There is no separate ready screen. Keep confirmations for
account/photo deletion, blocking, removing connections and resetting the Garden.

## Profile customization

Profile opens on your profile, with a Your profile / Preview switch; Preview
shows the saved card as Friends or Dating would see it, without a dialog. A
"Finish your profile" card lists only what is missing, each linking to that
field. Photos are managed inline on Profile with the same controls as the photo
manager. Tapping a photo opens a full-image preview with an action to make it
the profile photo. People can order their interests; the first is their top interest and
leads their card. Ordering is presentation only: matching treats interests as
an unordered set. Education, occupation and languages can each be shown to
Friends and Dating, Friends only or Dating only. One owned Garden item (or the
Pebble) can appear on the card. Another person's order and Garden item use the
same audience as profile photos, and stale choices are dropped, never shown.

Photo previews also let people save an optional caption that follows the photo
when they reorder it. Friends and Dating display the caption for the current
photo. Profiles can have up to three optional prompts per mode. People can choose
which mode shows each answer and write an optional Dating bio. These choices
are available after onboarding.

## Onboarding and matching setup

Open with a single mobile form for display name, user-chosen username and private
birthday. Use clearly labeled numeric month, day and year fields. A confirmed
adult profile enters the requested app screen or Garden. Save the supported device
timezone as the initial schedule default. The schedule shows the saved timezone
and lets people search or use their current device timezone. Put matching setup
beside the matching action and open it in a focused, full-screen mobile dialog.

Each matching feature requires one saved profile photo, at least one interest
and a confirmed search area. Friends and Dating have separate areas. Weekly
availability is optional.
In matching setup, choosing a photo stages a preview. Save and continue uploads
the selected photo and saves the interests before opening the next step.
Profile and matching setup offer a photo manager with up to four ordered photos.
Press and hold a photo to reorder it. The first is the profile photo. Friends and
Dating cards support swiping when a person has more than one photo, with
keyboard navigation on the photo viewer.

Use my current location requests device permission directly. After permission is
granted, enable the account's location-search setting and center the picker on
the device location. The person confirms the search area before it is saved.

## Real data and service states

The API owns authentication, and its realtime socket delivers private messaging change notifications. Its `/api` routes, with
the contracts in `shared/`, own account, preferences, matching, events, connections, messages, photos and safety receipts.
Do not turn fixtures into apparently real people, notifications or saved settings.
Loading, empty, unavailable, conflict and unconfirmed-write states stay distinct.
A failed write never establishes success. Versioned resources retain their existing
revision checks and explicit reconciliation requirements.

Finishing Friends or Dating setup starts discovery for that mode. State the
visibility change on the final action and preserve existing privacy choices.
Dating drafts and search-area confirmations do not start discovery by themselves.
Device location requires an explicit action;
Profile home and per-mode search areas stay separate. Interests belong to the
profile; the time zone, the sharing choice and weekly free times to the schedule.

Dating targets derive from clear gender/sexuality labels with reciprocal checks;
only ambiguous/nonbinary combinations require clarification. Interests are capped
at five, with at least one interest (provided or custom) and at most two custom labels.
Avoid persistent explanatory microcopy when labels suffice; show errors and required
clarification only when relevant. Availability From/Until fields share a row on mobile.

Search area uses one summary row and a map picker subview, full-screen on
mobile. Search neighborhoods, optionally center with device location, then move the
map beneath a fixed pin and explicitly confirm. No Home/Temporary selector, GPS on
mount, background tracking, or public people/pins map. Keep map attribution visible;
opening and canceling never change saved preferences. A map that cannot load shows
an unavailable state with a retry, never a synthetic map; search and device location
still choose an area without it.

Garden uses the reference's #e8efed sky, pixel clouds, illustrative floating islands,
forest-green wordmark and cream bottom Build tray. `features/garden/sky.css` loads
after the general shell styles; do not restore the dotted workspace background.
Weekly Activity previews remain device-local and never claim real attendance or meetings.

Garden balances, purchases, placements and unique Random Pebble unlocks now use
an authenticated account service. The server awards 300 starting Pebbles, a 100
one-time onboarding reward, 20 per UTC-day check-in, and 50 on the fifth distinct
check-in of a UTC week. Sustained mutual conversations can earn 30 once per peer
(up to twice weekly), plus 20 for keeping in touch in a later week. A muted sage
pole-free flag has a red dot only when a server-confirmed reward is claimable.
Its compact cream sheet shows reward rows and seven UTC ledger-based check-in
circles; fuller rules stay collapsed.
See `docs/PEBBLE-ECONOMY.md` for activation and test boundaries. Purchases and
rewards fail closed when the service is unavailable; no local currency fallback.
New account gardens start blank with one Pebble. Landscape stays fixed; decorations
can be dragged. Reset refunds actual regular purchases and returns collected rocks
to free inventory without refunding or rerolling unlocks. Previous device saves
are retained but are not imported as trusted ownership or currency.
Unsupported planning, provider sessions, support delivery and account export must not
show simulated success. Use the existing policy contact for manual data requests.

## Prototype parity and age visibility

The approved initial release is 18+ across the app. Onboarding/profile
save reject under-18 birthdays; the API enforces the same boundary. Saved
birthdate corrections require support. Presentation checks never replace backend
authorization. Do not weaken backend guards in a visual parity change.
