# Stage 1: build the static React frontend
FROM node:20-alpine AS frontend-build

WORKDIR /build/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./
# Leave VITE_API_URL empty to use same-origin relative URLs (served by backend/server.mjs).
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

# Stage 2: minimal production runtime (single Node server for API + static UI + watch scheduler)
FROM node:20-alpine

ENV NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public

WORKDIR /app

COPY backend ./backend
COPY --from=frontend-build /build/frontend/dist ./public

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-8787}/health" >/dev/null || exit 1'

CMD ["node", "backend/server.mjs"]
