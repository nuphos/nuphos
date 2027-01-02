# syntax=docker/dockerfile:1.7

# --- deps: install production deps using the lockfile ----------------------
FROM oven/bun:1.4.3-alpine AS deps
WORKDIR /app
COPY apps/backend/package.json apps/backend/bun.lock ./
RUN bun install --frozen-lockfile --production

# --- runtime: copy deps + source, run with bun -----------------------------
FROM oven/bun:1.4.3-alpine AS runtime
WORKDIR /app
# The event loop stall log samples stacks every 10 ms rather than Bun's 1 ms.
ENV NODE_ENV=production \
    PORT=3000 \
    BUN_JSC_sampleInterval=10000

COPY --from=deps /app/node_modules ./node_modules
COPY apps/backend/package.json ./package.json
COPY apps/backend/tsconfig.json ./tsconfig.json
COPY apps/backend/src ./src
COPY apps/backend/scripts ./scripts
COPY --chmod=0755 apps/backend/bin/nuphos-admin /usr/local/bin/nuphos-admin

# Drop privileges. The oven/bun image ships with the `bun` user (uid 1000).
USER bun

EXPOSE 3000
CMD ["bun", "run", "src/index.ts"]
