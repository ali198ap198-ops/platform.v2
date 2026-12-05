# The web server: Caddy with automatic HTTPS, serving the built frontend and
# passing /api/* on to the backend. Built from the repository root by
# docker-compose.yml; see docs/drift.md.
FROM node:22-alpine AS frontend

WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# The API is served under /api on the same origin as the app.
ENV VITE_API_URL=/api
RUN npm run build

FROM caddy:2.11-alpine

COPY deploy/Caddyfile /etc/caddy/Caddyfile
RUN SITE_DOMAIN=localhost ACME_EMAIL=validate@example.com \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=frontend /src/dist /srv
