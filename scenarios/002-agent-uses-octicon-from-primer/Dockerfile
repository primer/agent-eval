# syntax=docker/dockerfile:1

# Build with script/build-scenario-images.ts from the repository root. Keep the
# base image in sync with DEFAULT_DOCKER_IMAGE in
# packages/agent-eval/src/sandbox/constants.ts.
FROM node:26.10.0-slim AS install

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates chromium curl git \
    && rm -rf /var/lib/apt/lists \
    && mkdir -p /var/lib/apt/lists

WORKDIR /home/sandbox/workspace

COPY script/install-scenario-dependencies /usr/local/lib/agent-eval/install-scenario-dependencies
COPY scenarios/002-agent-uses-octicon-from-primer/package.json ./

ARG PACKAGE_SOURCE=public
RUN --mount=type=secret,id=cfs_feed_token,required=false \
    --mount=type=tmpfs,target=/run/cfs-auth \
    PACKAGE_SOURCE="$PACKAGE_SOURCE" sh /usr/local/lib/agent-eval/install-scenario-dependencies \
    && chown -R node:node /home/sandbox/workspace

USER node

FROM install AS build

COPY --chown=node:node scenarios/002-agent-uses-octicon-from-primer/ ./
COPY --from=install --chown=node:node /home/sandbox/workspace/package.json ./package.json

RUN npm run --if-present build \
    && mkdir -p /tmp/scenario-build \
    && if [ -d dist ]; then cp -R dist /tmp/scenario-build/; fi \
    && if [ -d .next ]; then cp -R .next /tmp/scenario-build/; fi

FROM install AS final

COPY --from=build --chown=node:node /tmp/scenario-build/ ./
