# Pebble earning and account Gardens

## Economy

| Action | Pebbles | Limit |
| --- | ---: | --- |
| First account Garden | 300 | Once per confirmed account; initialized on first read |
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

- `/api/garden` reuses the verified bearer-token/actor transport, including Android's
  existing API base URL. Authenticated non-anonymous, email-confirmed accounts only.
- A private wallet, earnings/spending ledger and idempotency receipts live in
  PostgreSQL. The public RPC derives ownership from `auth.uid()`; callers cannot
  submit balances, timestamps, random outcomes, arbitrary snapshots or another owner.
- Row locks serialize claims and purchases across tabs/devices. Every command has
  a UUID request ID and expected revision. Replays cannot spend or award twice;
  changed request-ID reuse and stale revisions fail. Server-selected random rocks
  never duplicate; all four disable further unlocks.
- 60 new commands/account/minute in SQL; 120 API requests/IP/minute. Monetary values
  are bounded integers; maximum balance 1,000,000. Confirmed accounts can still be
  farmed by a determined person; this is not proof of one human per account.
  Nontransferable cosmetic currency and capped rewards limit that incentive.
- Refunds use actual server-stored costs. Reset/refund/undo cannot create income.
  Undo uses the last 20 server snapshots, preserves later earnings, and cannot
  undo a random unlock. Unlocks survive reset; placing them again costs zero.
- Direct table access is revoked with RLS enabled. Deleting the Auth account
  cascades to its Garden rows. No additional retention deadline is promised.
- Writes are not optimistic. Timeout/lost response leaves an explicit uncertain
  state and disabled actions until a read-only refresh reconciles the account.
  Neither storage edits nor clearing storage changes the account balance.

## Existing Gardens and development

Old `pebble:full-ui:community:v1:<owner>` saves are preserved untouched. They include
editable preview/test balances and cannot establish trusted currency or ownership.
The first server Garden starts with 300 and an empty platform. **Existing device
inventory/unlocks are not imported.** This migration detail stays in the handoff,
not in the compact earning menu. Any future
grandfathering should be an audited team-controlled migration, not a browser upload.

Server display cache uses `pebble:account-garden:v1:<owner>`. Historical daily scene
previews remain device-local, separate from earning history; they do not authorize
wallet mutations. Art, pixel rendering, drag controls, reset view and reduced motion
are retained. Test-Pebble controls enter a labeled in-memory development preview;
reload/Return to saved Garden discards it without touching the account. Production
clients cannot grant themselves test funds.

## Social reward UI

- Muted sage flag with a red, accessible reward-available dot. Server eligibility
  controls the dot, including refresh on open, focus, visibility and once a minute
  while the Garden is visible. No dot for error states or test-Pebble preview.
- Compact mobile bottom sheet, short reward rows, 44px minimum buttons, expandable
  rules. Monday–Sunday circles come from actual server ledger dates (UTC), not
  device history or the weekly count.

## Tests

The frontend half is covered by `frontend/tests/unit/garden-balance.test.tsx`,
`garden-earn-links.test.tsx`, `garden-history.test.ts`, `garden-integration.test.ts`
and `garden-storage.test.ts`. The SQL acceptance tests, API tests and browser specs
that verified the old Supabase implementation were removed with that backend
(`9bd2d7d`); the Garden port (docs/REBUILD.md, step 7.2) writes their replacements
against the rules above.
