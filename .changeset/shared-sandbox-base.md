---
'@primer/agent-eval': minor
---

Share sandbox layers across scenarios to reduce Docker disk usage. Default and image reference scenarios build on a shared sandbox base, and custom Dockerfiles can build `FROM ${AGENT_EVAL_BASE_IMAGE}` to share it too. Dockerfiles that use another base continue to work. See the [migration guide](https://github.com/primer/agent-eval/blob/%40primer/agent-eval%400.21.0/packages/agent-eval/docs/migrations/shared-sandbox-base.md).
