# Backend contract

Behavioral spec of the current backend (Express `api/` + Supabase Postgres functions,
Auth, Realtime, edge functions), written from code on the `rebuild` branch. It is the
reference the replacement TypeScript + Postgres backend is built and contract-tested
against. Code was the authority; nothing here was verified against a live database.

| Spec | Covers |
| --- | --- |
| [platform-auth.md](platform-auth.md) | HTTP conventions, Supabase Auth flows, realtime channel, push, photo storage plumbing, `auth.users` migration |
| [account-profile.md](account-profile.md) | Account, onboarding, profile details/customization/photos, settings, garden economy, usage |
| [matchmaking-safety.md](matchmaking-safety.md) | Friends/Dating discovery and scoring, Active Friends, search locations, blocks/reports, legacy queue |
| [social-events.md](social-events.md) | Connections, messaging, events, event picks, event groups, dining, ingestion jobs |

Production was installed from the legacy bigint bundle (`scripts/product-schema.mjs`),
not purely from `supabase/migrations`; see matchmaking-safety.md §0. Dump the live
schema before writing the data migration.
