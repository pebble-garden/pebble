# Feature status

This inventory compares the [launch design](../DESIGN.md) with the code in this
checkout. It does not assert deployment status. A catalog story uses local examples.
A working prototype alone never establishes API support.

| Feature | Reference | Existing implementation | Remaining work |
| --- | --- | --- | --- |
| Light palette and DM Sans | Approved | [Pebble UI](../../frontend/src/design/README.md) and catalog | Roll out the launch styles per entry after screen review |
| Student access | Approved | [Auth](../../backend/src/auth/) and existing adult checks | Verify school eligibility on each admission path and decide migration behavior |
| Four tabs | Approved | [Mobile shell](../../frontend/src/mobile/App.tsx) retains previous navigation | Integrate new destinations, icon clearance or fallback and Back handling |
| Event directory | Approved | [Client](../../frontend/src/features/events/client.ts) supports category, pagination and detail. [API](../../backend/README.md#event-directory) supports text search, multiple categories, date ranges and totals across pages | Connect the new filters and totals in the redesigned app. Add organizer and tags when source data is available |
| RSVP and sharing | Approved | [Public event schema](../../shared/events.ts) and [chat picks](../../shared/event-picks.ts) | Confirmation after external visits, attendance storage, public count, private list, deep links and native share |
| Food | Sample only | Dining ingestion was removed in the [rebuild](../REBUILD.md) | Decide feed and update policy before promising live menus |
| Friends discovery | Approved | [Friends](../../backend/src/friends/) and [matchmaking](../../frontend/src/features/matchmaking/) use existing setup checks | Replace location prerequisites end to end and integrate goals and age controls |
| Profile cards | Approved | [Profile](../../backend/src/profile/) and [photos](../../backend/src/photos/) support existing photos and prompts | Persist ordered mixed cards and reuse them in Discover, requests and preview |
| Messages and safety | Approved | [Conversations](../../backend/src/conversations/), [blocks](../../backend/src/blocks/) and [reports](../../backend/src/reports/) | Verify request quotes and event shares through loss of access and retries |
| Pebbles | Balance approved, values provisional | [Existing economy](../PEBBLE-ECONOMY.md) | Specify server awards before enabling new rewards. Boosts have no purchase flow. |
| Graphite | Deferred | Catalog experiment | No appearance setting at launch |
| Dating and Garden | On hold | Existing data and services | Keep out of redesigned navigation without deleting data |

When a row changes, link the relevant client, schema or acceptance test. Mark a
flow complete only after its empty, failure and access states have been verified.
