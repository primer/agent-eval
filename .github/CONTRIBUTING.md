# Contributing

## Prerequisites

Before contributing, ensure you have these tools installed:

- [Node.js](https://nodejs.org/en/download/) – Use the version specified in
  [.nvmrc](../.nvmrc).
  - On macOS, we recommend using [mise](https://mise.jdx.dev/) to manage
    Node versions.
- [Corepack](https://www.npmjs.com/package/corepack) to manage package managers like `pnpm` for this project.
- [Git](https://github.com/git-guides/install-git)

## Getting started

Before making a contribution, check to see if an issue already exists for the feature or bug you want to work on. If not, create a new issue to discuss your idea. Feel free to make a Pull Request along with the issue, no need to wait for approval before starting work. We welcome contributions from everyone, regardless of experience level.

The code for `@primer/agent-eval` lives in `packages/agent-eval`. You can set up
the project by cloning it and running `script/setup`. There are some other tasks
that may be helpful for you in the course of development:

| Command                     | Description                              |
| :-------------------------- | :--------------------------------------- |
| `pnpm turbo run build`      | Run the build task across all workspaces |
| `pnpm turbo run lint`       | Run the lint task for the project        |
| `pnpm turbo run test`       | Run the tests for the project            |
| `pnpm turbo run type-check` | Run TypeScript across all workspaces     |

You can all tasks available with `turbo` in [`turbo.json`](../turbo.json). You
can optionally filter these tasks with `--filter` to target a specific
workspace.

## Installing packages in sandboxes through CFS

Set `AGENT_EVAL_PACKAGE_SOURCE=cfs` when you run `script/run-benchmark.sh` or
`script/run-experiment.sh` in `run` or `shard` mode. The default is `public`.

```sh
AGENT_EVAL_PACKAGE_SOURCE=cfs script/run-benchmark.sh <benchmark-name>
```

This requires the `gh-cfs` extension. Make sure `gh cfs doctor --auth` passes
before you start.

- The script starts a Verdaccio proxy on the host through `gh cfs`. Only this
  proxy holds the CFS credentials.
- The script exports the proxy URL as `AGENT_EVAL_NPM_REGISTRY`. Scenarios
  pass it to their `Dockerfile` as the `NPM_REGISTRY` build arg, which writes
  it to the `node` user's `~/.npmrc`. Sandboxes never get a token.
- New scenarios copied from `scenarios/000-nextjs-template` inherit this
  setup.
- With the `public` source, an `AGENT_EVAL_NPM_REGISTRY` that you set yourself
  passes through unchanged.
- The proxy keeps its config, package cache, and log in `.registry-proxy/<port>/`.
  Only one proxy can use a port at a time. If a force-killed run leaves
  `.registry-proxy/ports/<port>.lock`, remove that directory before retrying.
- Set `REGISTRY_PROXY_PORT` to change the port (default `4873`).
- The proxy listens on `127.0.0.1` by default, and sandboxes reach it through
  `host.docker.internal`. On Linux, set `REGISTRY_PROXY_LISTEN_HOST` to the
  Docker bridge IP (for example `172.17.0.1`); sandboxes then use that IP.
  Avoid `0.0.0.0` because it exposes the proxy to the network.

Sandboxes can still reach other registries. This mode does not block that
egress yet.
