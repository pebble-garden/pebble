# Pebble

A student social app for finding friends, dates and campus events.

**This branch (`rebuild`) is mid-rewrite.** The Express + Supabase backend has been
removed and is being replaced by a self-hosted TypeScript + Postgres backend. See
[docs/REBUILD.md](docs/REBUILD.md) for the plan and decisions, and
[docs/contract/](docs/contract/README.md) for the old backend's recorded behavior.
The old code remains on `main`.

## Develop

Node 22 and pnpm (version pinned in `package.json`). Nix users: `nix develop`.

```sh
pnpm install --frozen-lockfile
pnpm dev          # web frontend (proxies /api to API_PORT, default 3001)
pnpm dev:mobile   # mobile frontend (Capacitor app source)
pnpm verify       # lint, unit tests, build
```

- Web (`src/web/`): the public site, landing page, events and legal pages.
- Mobile (`src/mobile/`): the signed-in app, shipped through Capacitor for Android.
- Design authority: [docs/DESIGN.md](docs/DESIGN.md); route plan: [docs/UI-PLAN.md](docs/UI-PLAN.md).
