# syntax=docker/dockerfile:1
# Single image: Next.js site + registry API + Kinder bot (one process tree).
# Build:  docker compose build
# Run:    docker compose up -d
# The SQLite database lives in the named volume /data (KINDER_DB_PATH=/data/kinder.db).
# Secrets are NOT baked in: pass them with .env.production (see .env.production.example).

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    KINDER_DB_PATH=/data/kinder.db
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/.next ./.next
COPY next.config.mjs ./next.config.mjs
COPY config ./config
COPY deployments ./deployments
COPY data ./data
COPY db ./db
COPY bot ./bot
COPY scripts/start-all.mjs scripts/db-seed-public.mjs scripts/db-lib.mjs ./scripts/
RUN mkdir -p /data && chown -R node:node /app /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "scripts/start-all.mjs"]
