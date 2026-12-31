# syntax=docker/dockerfile:1

FROM oven/bun:1.4.5 AS bun-bin

FROM node:24-slim AS builder
WORKDIR /app
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun

# Firebase Web SDK public config is compiled into Vite dist/ at build time (must target smart-6caa7)
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_DATABASE_URL
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_STORAGE_BUCKET
ARG VITE_FIREBASE_MESSAGING_SENDER_ID
ARG VITE_FIREBASE_APP_ID
ARG VITE_FIREBASE_MEASUREMENT_ID
ARG VITE_FIREBASE_DATABASE_ID="(default)"

ENV VITE_FIREBASE_API_KEY=$VITE_FIREBASE_API_KEY \
    VITE_FIREBASE_AUTH_DOMAIN=$VITE_FIREBASE_AUTH_DOMAIN \
    VITE_FIREBASE_DATABASE_URL=$VITE_FIREBASE_DATABASE_URL \
    VITE_FIREBASE_PROJECT_ID=$VITE_FIREBASE_PROJECT_ID \
    VITE_FIREBASE_STORAGE_BUCKET=$VITE_FIREBASE_STORAGE_BUCKET \
    VITE_FIREBASE_MESSAGING_SENDER_ID=$VITE_FIREBASE_MESSAGING_SENDER_ID \
    VITE_FIREBASE_APP_ID=$VITE_FIREBASE_APP_ID \
    VITE_FIREBASE_MEASUREMENT_ID=$VITE_FIREBASE_MEASUREMENT_ID \
    VITE_FIREBASE_DATABASE_ID=$VITE_FIREBASE_DATABASE_ID

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN npm run build

FROM node:24-slim AS prod-deps
WORKDIR /app
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM node:24-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    FIREBASE_PROJECT_ID=smart-6caa7

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src/server ./src/server
COPY --from=builder /app/src/types ./src/types
COPY --from=builder /app/src/services/agents ./src/services/agents
COPY --from=builder /app/src/services/leadIntelligence.ts ./src/services/leadIntelligence.ts
COPY --from=builder /app/src/services/permissions.ts ./src/services/permissions.ts
COPY --from=builder /app/src/services/salesPerformanceIntelligence.ts ./src/services/salesPerformanceIntelligence.ts
COPY --from=builder /app/src/utils ./src/utils
COPY --from=builder /app/dist ./dist

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server.ts"]
