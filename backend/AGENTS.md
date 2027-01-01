# Backend

Read `backend/README.md` for module ownership, conventions and the testing workflow. Keep validation in shared contracts and enforce permissions on every relevant route.

Use synthetic records and isolated databases for tests. Run `pnpm --filter @pebble/backend typecheck` and `pnpm test:backend` for API changes.
