// Every table. Each module declares its own tables in `src/<module>/schema.ts`; a new module adds
// one line here. Migrations are generated from this file (see backend/README.md).
export * from '../auth/schema.js'
export * from '../http/schema.js'
