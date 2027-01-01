# Shared contracts

This workspace owns Zod schemas and types used by both clients and server. Keep UI, database and transport code out of it.

Update readers, writers and examples together. Treat public and private response shapes separately. Run `pnpm typecheck` and relevant client and server tests.
