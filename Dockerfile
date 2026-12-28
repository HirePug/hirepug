FROM oven/bun:1.5.0-slim AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.5.0-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
# Asks again after 1 second when the answer of a DNS server is lost, not after 5.
ENV RES_OPTIONS="timeout:1 attempts:5"
COPY --from=build /app/.output ./.output
COPY --from=build /app/drizzle ./drizzle
COPY LICENSE ./
# A new named volume copies this ownership, so the app can write to it.
RUN mkdir -p /data/uploads && chown -R bun:bun /data
USER bun
EXPOSE 3000
CMD ["sh", "-c", "bun .output/migrate/index.mjs && exec bun .output/server/index.mjs"]
