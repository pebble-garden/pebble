# Frontend

Mobile and public web share React components and the contracts in `shared/`. Read `docs/DESIGN.md` and `docs/UI-PLAN.md` from the repository root before UI work.

Use `@pebble/ui` for shared controls. Keep session-aware work with the owning feature. Load mobile styles only in the mobile entry.

Run `pnpm --filter @pebble/frontend test` and `pnpm --filter @pebble/frontend build`. Check both entry points if shared code changes.
