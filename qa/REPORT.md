# Android reliability loop

2026-11-05–06 · Final: `fix/garden-atomic-persistence` @ `8f45324` · AUTH MSG MATCH EVENTS HOME MOBILE + native Android · Complete

**Outcome:** All confirmed findings below are fixed in the tested scope. Final
implementation and independent verification each passed **793 unit tests and 268
browser tests**. No remaining confirmed P0–P2 issue in the final covered passes.
This is not a claim that the application is defect-free.

Android improvements: commit `1930978`, [PR #49](https://github.com/sadneo/meet-people/pull/49),
merged into `dev` as `8a94a9c`. Atomic Garden follow-up: commit `8f45324`,
[PR #51](https://github.com/sadneo/meet-people/pull/51), open and ready for review
against `dev`. No GitHub checks were reported for that branch at the final check;
the validation counts here are local results, not hosted CI results.

Verified bundled APK: `~/Downloads/Pebble-sandbox-debug-20261106.apk` (20.3 MiB),
with adjacent `.apk.sha256` and `.apk.source.json`. Its product-source fingerprint
matches `8f45324`. The older undated APK is unchanged.

## Scope and safety

Repeated adversarial testing, confirmed-bug repair, independent review and retest.
Stop after consecutive clean focused passes plus the full regression suite, not a
claim of zero possible bugs. Existing uncommitted Events filter changes preserved;
starting diff archived in `scratch/starting-changes.patch`.

No database resets, hosted account writes, production changes or deployments.
Commits and pushes were subsequently authorized; local QA artifacts are excluded.
Docker/local services are unavailable; browser tests use the existing isolated
mobile-entry Vite server and account/API fixtures. Native tests use an isolated
emulator where possible. Any live-reload QA APK is explicitly a test harness,
not a distributable production APK. Downloads remain in
`~/Downloads/pebble-android-build/`.

## Round 1: hunt

Six area testers cover small screens, failed/delayed network requests, rapid
actions, stale responses, navigation, draft preservation and recovery. Lead
investigates native Back, keyboard/insets, notification routing and session
cleanup. Prior MOBILE-01/02 layout findings were repaired in an isolated worktree
with fail-before/pass-after tests.

## Issues

| ID | Sev | Summary | Status |
| --- | --- | --- | --- |
| Prior MOBILE-01 | P2 | Short-screen discovery hides identity beneath fixed actions | Fixed and verified |
| Prior MOBILE-02 | P2 | Discovery/preferences/chat touch targets below 44px | Fixed and verified |
| Prior NATIVE-01 | P2 | Dating notification opens Friends | Fixed and verified |

## Integrated fixes and subsequent rounds

| ID | Sev | Summary | Current status |
| --- | --- | --- | --- |
| Prior MOBILE-01 | P2 | Candidate identity obscured on short phones | Fixed; browser verified |
| Prior MOBILE-02 | P2 | Sub-44px discovery/preferences/chat controls | Fixed; browser verified |
| Prior NATIVE-01 | P2 | Dating notification opens Friends | Fixed; route unit/browser verified |
| AUTH-01 | P2 | Email lookup exposes raw HTTP/JSON | Fixed; unit/browser verified |
| MSG-01 | P2 | Navigating away loses pending/unconfirmed send identity | Fixed; unit/browser verified |
| EVENTS-01 | P2 | Event detail navigation loses category/page | Fixed; browser verified |
| EVENTS-02 | P2 | Failed list load discards category catalog | Fixed; browser verified |
| HOME-01 | P2 | Concurrent local Garden writes lose purchases | Fixed with authoritative IndexedDB transactions; independently verified twice |
| MOBILE-03 | P2 | Large text collapses Garden inventory | Fixed; browser and actual Android 200% font verified |
| MOBILE-04 | P2 | 200% text makes primary tab labels overlap | Fixed; browser and actual Android 200% font verified |
| NATIVE-02 | P2 | System Back leaves route instead of closing dialog | Fixed; native emulator verified |
| NATIVE-03 | P2 | Active logout bypasses push-token cleanup | Fixed; component/unit verified, FCM not exercised |
| NATIVE-04 | P2 | Push consent/listener/registration lifecycle is stale or unbounded | Fixed; mocked lifecycle/race/timeout/UI verified |
| NATIVE-05 | P2 | System Back leaves chat instead of dismissing options | Fixed in second pass; native verified |
| NATIVE-06 | P2 | Notification opt-out remains busy indefinitely | Fixed; independent repeated verification |
| NATIVE-07 | P2 | Stored opt-in appears off after session hydration | Fixed; independent repeated verification |

Every new tester finding was independently reproduced by the lead before repair.
Prior MOBILE-01/02 and NATIVE-01 were reproduced in the preceding review. Full
finding files contain steps, expected/actual behavior and screenshots; native
logout and push lifecycle use transport-mocked component tests rather than live
notification delivery.

### Repeated-loop evidence

- Initial six-area hunt found failures despite the previously passing suite.
- Lead triage scratch suite confirmed email diagnostics, Events state/catalog
  loss, stale Garden writes, large-text inventory collapse and duplicate send IDs.
- Native Back first pass fixed dialogs; second pass exposed chat-options ordering
  and fixed it separately. Emulator rounds **3 and 4: 6/6 each**, with no new issue.
- Three-button navigation emulator pass: **6/6**, then restored gesture mode.
- Native IME shown and dismissed: draft/route preserved; composer remains above
  navigation. This uses actual Android keyboard, not viewport approximation.
- Actual Android `font_scale=2.0` at 320 CSS px confirmed both large-text findings;
  emulator display/font settings are restored in a `finally` block.
- Garden's first stale-snapshot patch was rejected as incomplete when simultaneous
  two-tab stress lost **7/50** purchase pairs. A subsequent Web Locks/localStorage
  repair also failed independent no-reseed refund stress. Neither was accepted as
  a clean pass. IndexedDB readwrite transactions replaced localStorage authority.
- Final original no-reseed refund probe passed twice independently. Product
  100-cycle build/refund and transport-only IndexedDB stress passed twice, including
  transport tests without Web Locks. Migration, stale mirrors, aborts, account
  switching, stale Undo and explicitly unsaved fallback behavior are covered.
- Final **268 browser, 793 unit, 9 deployment tests** pass; typecheck, lint,
  web/mobile/API builds and diff checks pass. Independent final verification
  repeated the full unit/browser suites: see `verify-final.md` for exact scope.
- Actual API36 emulator final rounds `atomic-1` and `atomic-2`: **7/7 each**,
  including cold event-detail Back preserving search. Actual 200% Android system
  fonts verified readable inventory and contained five-tab labels at 320px.
- Real Firebase token callbacks and native opt-out passed with the device API
  mocked locally. No real account binding or end-to-end push delivery occurred.
- Actual bundled APK smoke passed secure `https://localhost` startup, login and
  register forms, policy Back/non-secret draft preservation, root minimize/resume,
  and absence of development navigation. Signature/private-env exclusion checked.

## Limits and cleanup

- Live Google sign-in, Maps provider configuration, end-to-end push delivery,
  database integration replay and OEM/physical-device acceptance are not established.
- Garden persistence is browser-local, not server/cross-device sync. Legacy saves
  import once; localStorage is only a mirror. Older tabs must reload. Denied
  persistence is visibly unsaved; site-data eviction/clearing and power-loss
  durability are not prevented.
- Cancellation cannot roll back native/server work already accepted. Push cleanup
  is bounded and best effort. Cosmetic notification-toggle styling is not claimed
  as fully polished by this pass.
- No provider changes, production deployment, backend scheduling/activation or
  matching eligibility changes were included.
- All seven temporary QA worktrees removed; complete Garden backup patch retained
  in `patches/garden-complete-worktree-backup.patch`. QA emulator and owned isolated
  Vite server stopped. Downloaded tools/caches remain isolated in
  `~/Downloads/pebble-android-build/` (approximately 12 GB), removable after testing.
  Original `~/Downloads/env.android-dev` is outside that folder and preserved.
- Canonical `qa/REPORT.md` is intentionally local/uncommitted; no product sources
  changed after the verified APK build. Evidence remains in this run's `scratch/`
  and `screenshots/`, with independent findings in `verify-round2.md` through
  `verify-final.md`.
