# One image for the web app, the worker, migrations and managing people: see docs/docker.md.
FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app

FROM base AS build
RUN npm install -g pnpm@10.28.0
# Packages are fetched from the lockfile alone, so changing the code doesn't fetch them again.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
# Then without what's only needed to build. The worker and scripts run from their source.
RUN pnpm install --frozen-lockfile --offline \
 && pnpm --filter web build \
 && rm -rf apps/web/.next/cache apps/web/.next/dev \
 && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --frozen-lockfile --offline --prod

FROM base
ENV NODE_ENV=production STORAGE_DIR=/data/files PLATFORM_PEOPLE_FILE=/data/people.json
COPY --from=build /app ./
# Next.js keeps what it works out here. Everything else in the image stays as it was built.
RUN mkdir -p /data/files apps/web/.next/cache && chown -R node:node /data apps/web/.next/cache
USER node
WORKDIR /app/apps/web
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["web"]
