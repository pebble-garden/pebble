# nginx serving the built web app and proxying /api to the API.
# Build from the repo root: docker build -f frontend/Dockerfile .
FROM docker.io/library/node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json frontend/
COPY shared/package.json shared/
COPY backend/package.json backend/
RUN pnpm install --frozen-lockfile --filter @pebble/frontend... --filter @pebble/shared
COPY shared shared
COPY frontend frontend
# VITE_* values are compiled into the bundle, so they are build arguments.
ARG VITE_GOOGLE_MAPS_API_KEY
RUN pnpm --filter @pebble/frontend build:web

FROM docker.io/nginxinc/nginx-unprivileged:1.30-alpine
# host:port of the API. Resolved per request, so a recreated API container is picked up.
ENV API_UPSTREAM=api:3001
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/frontend/dist/web /usr/share/nginx/html
EXPOSE 8080
