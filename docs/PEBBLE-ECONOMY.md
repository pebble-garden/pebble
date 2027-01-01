# Pebble earning and account Gardens

This describes the existing Garden ledger. Garden is on hold for the redesigned
app. Proposed social rewards and boosts in [the launch design](DESIGN.md) are
examples only. Preserve balances and use server-confirmed amounts.

## Economy

| Action | Pebbles | Limit |
| --- | ---: | --- |
| First account Garden | 300 | Once per confirmed account; shown from the first read and booked with the first command |
| Finish onboarding, then collect | 100 | Once, after saving display name, username and birthday |
| Check in from the flag panel | 20 | Once per UTC calendar day |
| Check in on five distinct days | 50 | Automatically with the fifth claim in a Monday–Sunday UTC week |

| Build a connection | 30 | Once per peer for life, at most two claims per UTC week; verified mutual exchanges on two shared days, at least 24h apart |
| Keep in touch | 20 | Once per UTC week overall; fresh mutual exchanges with a previously rewarded peer, at least 7 days after that award |

Maximum recurring earnings: **270 per week** (190 existing + up to 80 social).
No streak penalty, advertisements, payments, transfers, referral rewards, or rewards
for raw request/message volume. Both social accounts must be confirmed, non-anonymous,
at least 7 days old, active, connected and unblocked. Initial qualifying exchanges
must be within the last 30 days and after acceptance/current visible membership.
For keep-in-touch, both exchange days must be in this UTC week and at least 7 days
after the initial reward. Both participants need exchanges spanning at least 24h.
Friends and Dating use the same accepted connection and permanent per-peer reward key.
Removing/recreating a connection, switching mode, reset and repeated requests do not
re-award it. Claims select the eligible peer on the server, without accepting peer IDs.
The same safety pair lock used by blocking protects claims; eligibility is rechecked.
This verifies sustained in-app conversation, **not** a real meeting or the quality of
conversation. Determined coordinated accounts can still qualify within the caps;
there is no claim that software can prove friendship or eliminate all collusion.
No attendance or real-world-meeting claims, so there is no event reward. Current item prices:
decorations 10–70, landscapes 20–80, buildings 90/120/150 (Pebble Cave costs 150), rare/random rocks 300.
The starter allowance can buy a rock immediately or a useful collection of basic
items; ongoing check-ins fund a 300-Pebble collectible in roughly two weeks.

## Persistence and anti-abuse

- The API's `garden` module serves the Garden: `GET /api/garden` reads it and
  `POST /api/garden/commands` runs one command on it. Both need a session. A Garden
  is for a confirmed account whose profile shows an adult; anyone else is answered
  403 `garden_unavailable`.
- PostgreSQL holds one wallet row per user (`garden_wallets`: balance, placed items,
  opened geodes, positions, what each placed item cost, the undo stack and a
  revision) and a ledger (`garden_ledger`: one row for every amount earned or spent,
  under a key that can be paid only once). A user who never ran a command has no
  wallet row: a read answers a Garden with 300 Pebbles at revision 0 and writes
  nothing, and the first command creates the wallet and books the 300.
- The rules are TypeScript in `backend/src/garden/service.ts`; the database holds
  tables and constraints only. A command names what to do and nothing else. The
  server decides every amount, the peer a social reward is for and the rock a geode
  opens to; callers cannot submit balances, timestamps, random outcomes, snapshots
  or another owner.
- A command runs in one transaction under its user's lock, so claims and purchases
  from several tabs or devices happen one after another. A social reward first takes
  the lock of the pair, the one blocking takes, and checks under it that the pair
  still qualifies.
- Every command carries a UUID request id and the revision it expects. A command
  sent again under its request id changes nothing and answers with the Garden as it
  is; a request id used again for a different command is refused (409
  `request_conflict`), and so is a stale revision (409 `revision_conflict`). A geode
  never opens to a rock that was opened before; with all four open there is nothing
  left to open.
- A user may run 60 commands a minute and make 120 Garden requests a minute (429
  beyond either). Amounts are bounded integers and a balance stops at 1,000,000
  (409 `balance_limit`). Confirmed accounts can still be farmed by a determined
  person; this is not proof of one human per account. Nontransferable cosmetic
  currency and capped rewards limit that incentive.
- A refund is what the server stored as paid. Reset, remove and undo cannot create
  income. Undo keeps the last 20 layouts, puts back a layout and never a balance,
  and cannot go back past an opened geode. Opened geodes survive a reset; placing
  one again costs nothing.
- Deleting an account deletes its wallet and ledger with it. Request ids are
  forgotten after 30 days. No additional retention deadline is promised.
- The app shows only what the API confirmed, and reads the Garden before every
  command so that the command starts from the latest revision. When the Garden
  refuses a command, nothing is in doubt: the app reads the Garden again and shows
  it. A timeout or a lost answer leaves an explicit unconfirmed state with actions
  disabled until a read succeeds, and the command is not sent again. Nothing in
  browser storage can change a balance.

## What the app keeps on the device

- `pebble:account-garden:v1:<owner>` holds a copy of the last confirmed Garden.
  Nothing reads it back: writing it tells the other tabs of the same browser to
  read the Garden from the API again. Web Locks under the same name put those
  tabs' commands in order.
- `pebble:garden-history:v1:<owner>` holds the scenes Weekly Activity shows, one a
  day for 35 days. They are scenes only, without a balance, and never leave the
  device.
- Saves of the device-only Garden that came before accounts
  (`pebble:full-ui:community:v1:<owner>`) are neither read nor imported. Every
  account's Garden starts with 300 Pebbles and an empty platform.

## Social reward UI

- Muted sage flag with a red, accessible reward-available dot. Server eligibility
  controls the dot, including refresh on open, focus, visibility and once a minute
  while the Garden is visible. No dot while the Garden is in an error state.
- Compact mobile bottom sheet, short reward rows, 44px minimum buttons, expandable
  rules. Monday–Sunday circles come from actual server ledger dates (UTC), not
  device history or the weekly count.

## Tests

`backend/test/garden.test.ts` tests the rules above through the API, against a real
database. `frontend/tests/unit/garden-state.test.ts` covers how the app's Garden
state talks to the API, `garden-catalog.test.ts` holds the build drawer's prices to
the API's catalog, and `garden-earn.test.tsx`, `garden-balance.test.tsx` and
`garden-history.test.ts` cover the earning sheet, the balance pill and the device's
daily scenes.
