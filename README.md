# Pebble

Pebble helps Stony Brook students meet friends and discover campus events.
The React clients share a TypeScript API backed by Postgres. The mobile redesign
is in progress. Some existing screens still show features outside launch scope.

- [Start here](docs/README.md) for project ownership, scope and decisions.
- [Review the prototype](prototypes/README.md) and [handoff](prototypes/HANDOFF.md) without an API.
- [Check feature status](docs/product/FEATURE-STATUS.md) before connecting a screen.
- [Choose a checkout](docs/WORKTREES.md) before editing or running services.

## Design system

Browse [shared React components, color roles and visual rules](frontend/src/design/README.md).
After installing dependencies, run `pnpm storybook` for the local catalog at
[127.0.0.1:6006](http://127.0.0.1:6006/). The catalog runs independently of the API.

## Develop

You need Node 22, pnpm (version pinned in `package.json`) and Docker or Podman with
Compose v2. `nix develop` (or direnv) provides all but the container engine.

```sh
pnpm run setup                    # frozen install, creates .env only if absent
pnpm dev
```

`pnpm dev` starts Postgres and Mailpit with `docker compose up`, then runs the API and both
Vite servers with hot reload. Ctrl-C stops the API and Vite; the containers keep
running until `docker compose down`.

| | |
| --- | --- |
| Signed-in app (`frontend/src/mobile/`, also the Capacitor Android app) | http://127.0.0.1:3002 |
| Public site (`frontend/src/web/`) | http://127.0.0.1:3000 |
| API (applies migrations on start; Vite proxies `/api` to it) | http://127.0.0.1:3001 |
| Mail sent locally | http://127.0.0.1:8025 |

`pnpm --filter @pebble/backend seed:dev` fills an empty dev database with seven made-up people
(`ada@example.test` through `gus@example.test`, password `pebble-dev-password`). Sign in as
`ada`: the account has photos, Friends and Dating near campus, a chat with `ben`, a request from `cleo`,
a block on `dan` and a Garden. It refuses a database that has any user.

```sh
pnpm verify          # lint, frontend tests, build
pnpm test:backend    # integration tests against the Compose Postgres
docker compose --profile app up -d --wait --build   # the built images behind nginx: site on :8080, app on :8082
```

```
frontend/      React app, its tests, the Android project, and the nginx image that serves it
backend/       API server and its image
shared/        zod contracts used by both
compose.yaml   db, mail; with --profile app also api and web
deploy/        production stacks, rollout and backups: see docs/DEPLOY.md
```

Design authority: [docs/DESIGN.md](docs/DESIGN.md); route plan: [docs/UI-PLAN.md](docs/UI-PLAN.md).

## Development checks

Use Node 22, the pinned pnpm, Bash, curl and Docker Compose v2. From the root,
run `pnpm --filter @pebble/frontend exec playwright install --with-deps chromium`
once for Linux browser tests.

| Root command | Purpose |
| --- | --- |
| `pnpm services:up` / `pnpm services:stop` | Start or stop Postgres (54329) and Mailpit (1025, UI 8025), retaining data |
| `pnpm dev` / `pnpm health` | Run both clients and API, then check Compose and API readiness on 3001 in another shell |
| `pnpm seed:test` | Validate fictional seed data in a new disposable database and discard it |
| `pnpm verify`, `pnpm typecheck`, `pnpm exec knip` | Lint, units, builds, workspace types and unused code |
| `pnpm storybook` / `pnpm test:a11y` | Catalog on 6006 or design suite on 6016 including keyboard checks |
| `pnpm preview:build` | Separate web, mobile and Storybook outputs in frontend/dist |
| `pnpm test:e2e` | Build both apps and run Chromium against web 6310, test API 6311 and mobile 6312 |

E2E reserves these loopback ports and fails on collisions. Each run creates a
random Compose project, ephemeral PostGIS port, database and password. The API
uses the real routes and realtime service with captured mail, canned geocoding,
no push credentials and no scheduled ingestion. The shell removes the project on
exit. Never point this harness at an existing database. On failure use
`pnpm --filter @pebble/frontend exec playwright show-trace <trace.zip>` locally.
Native Back, safe areas, permission dialogs, push, deep links and the soft keyboard
still need device checks.
