# syntax=docker/dockerfile:1

# -----------------------------------------------------------------------------
# MD Viewer (Vite + nginx) — Bun 1.4 build, nginx serve
# Image: oven/bun:canary-alpine == Bun 1.4.x
# -----------------------------------------------------------------------------

FROM oven/bun:canary-alpine AS builder
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM nginx:1.27-alpine AS runner

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
