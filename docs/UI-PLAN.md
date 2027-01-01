# Mobile launch integration

[DESIGN.md](DESIGN.md) decides product behavior. This plan maps it to the existing code.
See [feature status](product/FEATURE-STATUS.md) before assuming a route or API is ready.

| Entry | Implementation owner | Preserve during integration |
| --- | --- | --- |
| Sign-in and setup | `frontend/src/auth/`, `features/account/`, `backend/src/auth/` | Recovery, verified identity, birthday, server admission and readiness before private navigation |
| Events and Food | `features/events/`, `shared/events.ts`, `backend/src/events/` | Keep search and committed filters on Back. Close discards filter drafts. Food is a sample. |
| Discover | `features/matchmaking/` and `backend/src/friends/` | One Friends surface. Gate delivery and requests on confirmed eligibility and allowance. Return to the same card. |
| Messages | `features/connections/`, `features/messaging/`, `backend/src/conversations/` | Preserve drafts and retry identity within the session. Clear private state on logout. Apply blocks on the server. |
| Profile and Pebbles | `features/account/` and `backend/src/profile/` | Reuse card rendering for preview. Preserve revision checks, audience restrictions and ledger history. |
| Public event | `frontend/src/web/App.tsx`, `features/events/` | The current public path is `/explore/:id`. The prototype URL is illustrative. Send only public event data and the approved count. |

Feature paths above are relative to `frontend/src/`. The mobile shell in
`frontend/src/mobile/App.tsx` owns four destinations and Back behavior. Start
a fresh signed-in session on Discover. Preserve the public build and native
links when changing route behavior.

## Verification

Check narrow screens, large text, Back, reduced motion, keyboard overlap, slow
reads, expired sessions and uncertain writes. Exercise both authenticated and
public links. A Storybook example demonstrates presentation. Verify API behavior
with integration tests and native behavior on a device.

See the [previous route inventory](archive/PREVIOUS-UI-PLAN.md) for existing
cache, account, realtime and recovery behavior during migration.
