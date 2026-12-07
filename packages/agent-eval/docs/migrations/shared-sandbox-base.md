# Build custom scenario images from the shared sandbox base

Starting in [0.21.0](https://github.com/primer/agent-eval/blob/%40primer/agent-eval%400.21.0/packages/agent-eval/CHANGELOG.md#0210),
agent-eval builds one sandbox base image and passes it to scenario Dockerfiles
as the `AGENT_EVAL_BASE_IMAGE` build arg. Images built from it share the
sandbox layers (Copilot tools, Chromium, mise, and `node` user setup) across
scenarios. Dockerfiles that use another base still work, but agent-eval adds
these layers to each scenario image, which uses more disk space.

The base starts in `/home/sandbox/workspace` as the `node` user. Use
`USER root` for system packages and switch back to `USER node`. Copy files with
`--chown=node:node` so the agent can edit them. `AGENT_EVAL_BASE_IMAGE` is
reserved and cannot be set in `image.args`.

Before (`0.20.x`):

```dockerfile
FROM node:26-slim

WORKDIR /home/sandbox/workspace

COPY . .
RUN npm install
```

After (`0.21.0`):

```dockerfile
ARG AGENT_EVAL_BASE_IMAGE
FROM ${AGENT_EVAL_BASE_IMAGE}

COPY --chown=node:node . .
RUN npm install
```

The scenario configuration does not change.

## Verification

- Run `npx agent-eval scenario image build <name>`. The logs should not
  include `Adding sandbox layers to`.
- Run `docker image inspect <scenario image>` and confirm the
  `dev.primer.agent-eval.sandbox-base` label is present.
