# syntax=docker/dockerfile:1.7
#
# phlask-ng: the app server (`bun run start`) as one image. The built app and
# the data API on one port. See specs/deployment.md.
#
#   1. deps       all packages, for the build
#   2. build      `bun run build`: type-check, then dist/
#   3. prod-deps  the production packages only
#   4. runtime    Bun, git, an SSH client, tini; the server's sources, the
#                 contracts, dist/ and the production packages; not root
#
# Build and run on the invented sample data:
#   docker build -t phlask-ng:dev .
#   docker run --rm -p 127.0.0.1:4174:4174 -v phlask-ng-data:/data \
#     -e PHLASK_ALLOWED_HOSTS=localhost phlask-ng:dev
#
# Debian, not Alpine: the gitsheets library's native core is built for glibc.
# Keep BUN_VERSION in step with .tool-versions (a test checks it).
ARG BUN_VERSION=1.5.0

# ----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# ----------------------------------------------------------------------------
FROM deps AS build
COPY . .
RUN bun run build

# ----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
# --omit=peer leaves out Vite, which gitsheets-api names as an optional peer
# for its dev-server plugin; fastify, its one required peer, is a dependency.
RUN bun install --frozen-lockfile --production --omit=peer

# ----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS runtime

# git: the server clones the data repository and the data API commits to it.
# openssh-client: a private upstream over SSH with a deploy key.
# tini: PID 1, so a stop signal reaches the server and children are reaped.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git openssh-client tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
# The sample data is built from the contracts when no upstream is set.
COPY contracts ./contracts
COPY server ./server
COPY scripts/serve.ts scripts/data.ts ./scripts/
# The server imports plain modules from src/lib (settings, labels, the review's
# field rows). Copy the folder whole: a list of single files went stale in
# v0.4.2, when a new import was not added here and the image would not start.
COPY src/lib ./src/lib
COPY --from=build /app/dist ./dist

# Fail the build, not the deploy, when the server imports a file this image
# does not carry: resolve every import reachable from the entry point.
RUN bun build --target=bun scripts/serve.ts --outdir /tmp/import-check \
    && rm -rf /tmp/import-check

# The data folder: a volume on a cluster. Owned by the app's user so a fresh
# Docker volume is writable too.
RUN mkdir /data && chown 1000:1000 /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4174 \
    PHLASK_DATA_DIR=/data \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0

LABEL org.opencontainers.image.source="https://github.com/CodeForPhilly/phlask-ng" \
      org.opencontainers.image.description="phlask-ng: the PHLASK map experiment's app server and data API"

# The base image's `bun` user, by number so a cluster can check it is not root.
USER 1000:1000

EXPOSE 4174

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "scripts/serve.ts"]
