# Working in Pebble

- Check the worktree and branch with `git status -sb` before editing. Preserve unrelated changes.
- Read the AGENTS.md files on the path to the target. Keep shared rules here and local instructions in the narrowest relevant directory. CLAUDE.md imports the same rules.
- Start with `docs/README.md`. Follow launch decisions over older proposals. Keep design examples separate from server behavior.
- Use Node 22. Run workspace commands from the root. Report the checks run and any unverified paths. Use Conventional Commits when committing.
- Keep secrets, chat attachments and personal records out of version control. Use synthetic test cases.
- Major areas are `frontend/` for React, `backend/` for the API, `shared/` for contracts, `prototypes/` for design review and `deploy/` and `infra/` for operations.

# Package Management

This project uses pnpm exclusively.

- NEVER use `npm`.
- NEVER use `npx`.
- Use `pnpm install` instead of `npm install`.
- Use `pnpm add` instead of `npm install <package>`.
- Use `pnpm run <script>` or `pnpm <script>` instead of `npm run <script>`.
- Use `pnpm dlx` instead of `npx`.
- Do not create or modify `package-lock.json`.
- `pnpm-lock.yaml` is the canonical lockfile.

# Frontend

- Read `docs/DESIGN.md` before designing or changing product UI.
- Refer to `docs/UI-PLAN.md` as well for the direction for the app UI
- Reuse existing frontend components when available.
- `docs/DESIGN.md` is the product-design authority.
- Check `frontend/src/design/README.md` before adding a shared control.
- Import reusable UI from `@pebble/ui` (the public entry of `frontend/src/design`). Keep service calls, account permissions and feature state with the feature.
- Use semantic color roles and shared type, spacing, surface and motion tokens. Keep the mobile overrides out of public web.
- Add a test for each new shared component. Cover meaningful states, accessible names, keyboard focus, 320px layouts and reduced motion.
- Run `pnpm test:design` for shared visual changes. Review screenshot differences before updating baselines.

## File placement

Search for the existing owner before adding a file. Extend that module when the
responsibility is the same. Name each file after its job. Avoid miscellaneous
folders and catch-all helpers. Remove superseded implementations once their
callers and tests have moved. Document a decision once and link to it elsewhere.

| Responsibility | Home |
| --- | --- |
| Feature screen, logic, local styles | `frontend/src/features/<feature>/` or `frontend/src/auth/` |
| Reusable control, composed view, layout or token | `frontend/src/design/{components,patterns,layouts,tokens}/` |
| Client data and request state | `frontend/src/data/` |
| Browser and native adapters, touch and haptics | `frontend/src/platform/` |
| Entry points, navigation and startup | `frontend/src/mobile/` or `frontend/src/web/` |
| Public artwork | `frontend/public/{brand,samples,illustrations,garden,icons}/` with browser manifest and favicon at root |
| Server domain and private rules | `backend/src/<domain>/` |
| Database schema and generated migrations | Owning domain and `backend/migrations/` |
| Shared API schemas and types | `shared/<domain>.ts` |
| API tests and fixtures | `backend/test/` |
| Unit, component, visual, journey and manual QA checks | `frontend/tests/{unit,design,review,app,qa}/` |
| Offline design and historical prototypes | `prototypes/pebble.html` and `prototypes/archive/` |
| Design decisions, scope, delivery status and history | `docs/DESIGN.md`, `docs/product/`, `docs/archive/` |
| Provisioning, live services and workflow automation | `infra/`, `deploy/`, `.github/workflows/` respectively |
| Workspace commands and checks | `scripts/` exposed in root package.json |

Keep build outputs, credentials and local experiments untracked. Commit generated
inputs required for reproducibility, including lockfiles, migration snapshots
and reviewed visual references. Review new root entries or client areas here and
in `scripts/check-structure.mjs`. Run `pnpm check:structure` before submitting.
