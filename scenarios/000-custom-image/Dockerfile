ARG AGENT_EVAL_BASE_IMAGE
FROM ${AGENT_EVAL_BASE_IMAGE}

COPY --chown=node:node . .
RUN npm pkg delete devDependencies.@primer/agent-eval \
  && npm install
