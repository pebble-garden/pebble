# From prototype to Pebble

Read the [launch decisions](../docs/DESIGN.md), [route plan](../docs/UI-PLAN.md)
and [feature matrix](../docs/product/FEATURE-STATUS.md) first. Open
[pebble.html](pebble.html) for behavior and [Pebble UI](../frontend/src/design/README.md)
for React. The matrix links to the current API and screen owners.

## Walkthrough and acceptance

| Start under Jump to | Exercise | Expected result |
| --- | --- | --- |
| New account and setup | Enter a non-campus email, then try a campus address | Clear rejection, then sample verification. Real admission requires server checks. |
| Discover | Swipe cards, reply to a card and cancel | Restore the same person and card. Never send on Cancel. |
| No more profiles or Daily request limit | Inspect recovery actions | Distinguish no matches from a temporary allowance limit. |
| Events | Search, select two dates and tags, dismiss, then repeat and apply | Keep committed filters on dismissal. Match any chosen type and every chosen tag. |
| Events | Open an event, visit the listing, return and choose Not yet | Keep attendance unchanged. Only explicit confirmation marks someone as going. |
| Events | Share to a friend or open system options | One confirmed message or the native share screen. Cancellation sends nothing. |
| Shared link, no account | Open the listing and return | No sign-in prompt or RSVP confirmation. Check the **response** contains no attendee names, photos, initials or IDs. |
| Profile | Preview a card | Same content as Discover without self-directed actions. |

## Implementation sequence

1. Reuse the shared controls and layouts. Keep navigation and data loading in the owning feature. Test the light launch style at 320px before enabling it in an app entry.
2. Agree on student access, discovery readiness and the ordered card contract. Preserve current users, permissions, blocks and saved records.
3. Extend event queries and shared schemas. Count matches across the directory. Store external visits separately from confirmed attendance. Verify private attendee visibility and the public response independently.
4. Connect messages, real profile edits and rewards. Use the existing retry identity for sends. Reconcile uncertain writes before another attempt.
5. Verify native Back, keyboard, external return after process restart, share cancellation and deep links on devices.

## What stays behind

Sample people, images, menus, dates, reward amounts, URLs and confirmations are
illustrations. No prototype control may authorize a write. Keep phone frames,
jump controls, inline scripts and mock system screens out of product bundles.
Use the calendar fallback while the proposed mark is pending. Keep Food and
boosts provisional until their data sources and rules are agreed.

## Done for each flow

- [ ] Verify real reads, empty results, failed and delayed responses, cancellation and recovery.
- [ ] Test guest, signed-in and blocked views where applicable. Verify permissions server-side.
- [ ] Check keyboard focus, reduced motion, safe areas, large text and narrow displays.
- [ ] Run `pnpm verify` and `pnpm test:design`. Run `pnpm test:backend` against disposable Postgres for API changes.
- [ ] Update the matrix with evidence and list any outstanding device checks.
