FROM node:26.10.0-slim

# Optional npm registry for the node user (set through AGENT_EVAL_NPM_REGISTRY)
ARG NPM_REGISTRY=""
RUN if [ -n "$NPM_REGISTRY" ]; then printf 'registry=%s\n' "$NPM_REGISTRY" > /home/node/.npmrc && chown node:node /home/node/.npmrc; fi

RUN mkdir -p /home/sandbox/workspace && chown node:node /home/sandbox/workspace
WORKDIR /home/sandbox/workspace

COPY --chown=node:node . .

USER node
RUN npm pkg set name=example \
  && npm pkg delete devDependencies.@primer/agent-eval \
  && npm install \
  && npm run build
