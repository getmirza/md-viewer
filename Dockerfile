# syntax=docker/dockerfile:1

FROM oven/bun:canary-alpine AS builder
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM node:22-alpine AS runner
WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY server.mjs ./server.mjs

EXPOSE 80
CMD ["node", "server.mjs"]
