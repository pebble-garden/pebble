# Mobile launch scope

**Approved direction** for Pebble at Stony Brook. This is a release boundary.
[Design decisions](../DESIGN.md) specify interactions and [feature status](FEATURE-STATUS.md)
tracks delivery separately.

## In scope

- Light appearance, white surfaces, crimson actions and DM Sans. Keep the existing wordmark.
- Student accounts with verified Stony Brook email and the existing 18+ requirement. Protect recovery and account deletion.
- Four icon-only destinations in order, Events, Discover, Messages and Profile. Open on Discover.
- Campus events, search, staged filters, details, external RSVP confirmation and sharing. Signed-out guests can read an event with an attendance count only.
- Friends discovery, photo and mixed cards, preferences, requests, conversations, blocking and reporting.
- Profile preview and editing. Show confirmed Pebble balances and activity when available.

## Pending decisions and dependencies

- Food is an illustrative layout until a source, freshness rules and unavailable state are defined.
- Boosts and reward values are provisional. Do not charge or credit based on sample data.
- Confirm the campus icon can be used before launch or use the calendar fallback.
- Settle student eligibility for existing accounts and the no-location discovery contract before switching the live flow.

## Outside this release

Keep Graphite in test fixtures. Omit Dating, Garden and device location from the
redesigned flow. Preserve existing records, permissions and server guards.
Campus venues can still show an address. The public marketing site's scope
is documented [separately](../PUBLIC-FRONTEND.md).
