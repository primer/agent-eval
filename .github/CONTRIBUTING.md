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

## Scenario dependencies

Each scenario has a `Dockerfile` that `script/build-scenario-images.ts` builds
from the repository root and tags `agent-eval/scenarios/<scenario>:local`. Its
shared runtime base provides Chromium and ffmpeg. The sandbox reuses those
packages and the tools image's mise binary for each fixture. The `install`
stage renames the package to `example`, removes the
`@primer/agent-eval` devDependency, and runs `npm install`. Its `build` stage copies the scenario files and runs the build
script. The script then builds the agent-eval scenario image on top. The
scenario config uses the local image, and its `setup` renames the package to
`example` and removes the devDependency again, because agent-eval copies the
scenario files over the image.

`script/run-experiment.sh` and `script/run-benchmark.sh` prebuild only the local
fixture images used by the selected trials, after applying runner and shard
filters. Agent-eval adds the workspace overlay on first use and reuses it for
the rest of the run. To build fixtures and their overlays yourself:

```sh
node script/build-scenario-images.ts [scenario...]
```

The script builds 4 scenarios at a time. Set `SCENARIO_BUILD_CONCURRENCY` to
change this.

| `AGENT_EVAL_PACKAGE_SOURCE` | Installs dependencies from                        |
| :-------------------------- | :------------------------------------------------ |
| `public` (default)          | The public npm registry                           |
| `cfs`                       | GitHub Central Feed Services (CFS) through gh cfs |

With `cfs`, the build script runs `docker build` through `gh cfs`, which needs
the gh-cfs extension and a `gh cfs login`. If `CFS_TOKEN_FILE` is set, the
script passes that file as the `cfs_feed_token` build secret instead. Keep token
files outside the repository; the script fails if one is inside it.

```sh
AGENT_EVAL_PACKAGE_SOURCE=cfs script/run-experiment.sh <experiment-name>
```

When you copy a scenario, update the scenario directory in its `Dockerfile` and
the image name in its config.
