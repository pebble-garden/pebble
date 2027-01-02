# Retired backend contract

Historical reference for legacy imports and regression checks. See [the current API](../../../backend/README.md) for development.

| Spec | Covers |
| --- | --- |
| [platform-auth.md](platform-auth.md) | HTTP conventions, Supabase Auth flows, realtime channel, push, photo storage plumbing, `auth.users` migration |
| [account-profile.md](account-profile.md) | Account, onboarding, profile details/customization/photos, settings, garden economy, usage |
| [matchmaking-safety.md](matchmaking-safety.md) | Friends/Dating discovery and scoring, Active Friends, search locations, blocks/reports, legacy queue |
| [social-events.md](social-events.md) | Connections, messaging, events, event picks, event groups, dining, ingestion jobs |

Production was installed from the legacy bigint bundle (`scripts/product-schema.mjs`),
not purely from `supabase/migrations`; see matchmaking-safety.md §0. Dump the live
schema before writing the data migration.
