# The API image. Build from the repo root: docker build -f backend/Dockerfile .
FROM docker.io/library/node:22-alpine AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
COPY shared/package.json shared/
# The frontend is not installed, but pnpm wants every workspace manifest the lockfile names.
COPY frontend/package.json frontend/

FROM base AS build
RUN pnpm install --frozen-lockfile --filter @pebble/backend... --filter @pebble/shared
COPY shared shared
COPY backend backend
RUN pnpm --filter @pebble/backend build

FROM base
ENV NODE_ENV=production
RUN pnpm install --frozen-lockfile --prod --filter @pebble/backend... --filter @pebble/shared \
  && pnpm store prune && rm -rf /root/.cache /root/.local/share/pnpm
COPY --from=build /app/backend/dist backend/dist
# migrate.ts looks two levels above itself, which in the compiled layout is dist/backend/.
COPY backend/migrations backend/dist/backend/migrations
USER node
WORKDIR /app/backend
EXPOSE 3001
# Applies pending migrations, then serves.
CMD ["node", "dist/backend/src/main.js"]
