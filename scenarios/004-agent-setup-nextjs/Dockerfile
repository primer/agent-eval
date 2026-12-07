ARG AGENT_EVAL_BASE_IMAGE
FROM ${AGENT_EVAL_BASE_IMAGE}

# Optional npm registry for the node user (set through AGENT_EVAL_NPM_REGISTRY)
ARG NPM_REGISTRY=""
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi

COPY --chown=node:node . .

RUN npm pkg set name=example \
  && npm pkg delete devDependencies.@primer/agent-eval \
  && npm install \
  && npm run build
