# Scenarios

Scenarios are used to evaluate agent performance on a given task. By default, they live in a `scenarios` folder in your project.

Each scenario defines a prompt for the agent, a starting workspace, and checks or judges that evaluate the result. Scenarios are shared by [benchmarks](./benchmarks.md) and [experiments](./experiments.md), which select them by their folder names.

As an example, you may want to evaluate how well an agent adds a search feature to an existing application. The scenario provides the application and a prompt describing the task. Checks can verify that search works, while a judge can evaluate how well the result fits the rest of the application.

## Choose the evaluation target

Define the precise behavior being evaluated before choosing checks. Separate that target from work included only to elicit it. For example, a UI task used to elicit feedback does not justify grading Button imports, source files, DOM, or geometry unless those are themselves the evaluation target.

Prefer deterministic checks for directly observable events, such as a tool or skill invocation. State what the evidence proves: invoking a skill does not establish the quality of a feedback offer or whether consent was handled correctly. Use a judge only when the target genuinely requires semantic judgment, with evidence and a rubric for that criterion.

Evidence capture is infrastructure, not an agent-behavior score. Assert the target signal rather than returning an always-passing "transcript captured" outcome. Inspect available events directly instead of creating intermediate artifacts solely to read them back.

## Config

You can add a scenario by creating a folder in `/scenarios` with a `package.json`, the files the agent needs to start the task, and a `scenario.config.ts` file. Use `defineConfig` from `@primer/agent-eval/scenario` to configure the scenario.

```ts
// scenarios/001-agent-scenario/scenario.config.ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  description: 'Evaluate whether the agent can add search to an existing application',
})
```

The scenario's workspace files are copied into a [sandbox](./sandbox.md), where the agent works on the task described by `prompt`. The `description` explains what the scenario evaluates.

Add `checks` for deterministic verification, `judges` for model-based evaluation, or both.

### Checks

Checks are used to deterministically evaluate how well an agent performed on a task. They can run tools like Vitest or ESLint, compare files to a baseline, or collect measurements about the result.

Each check has a name and a `run` function that receives the sandbox. `checks[].run` is ordinary TypeScript: keep simple file reads, parsing, filtering, and event checks directly in the hook using `sandbox.readFile`, `sandbox.glob`, and other sandbox APIs. Do not spawn Node merely to read or process a file. Use `sandbox.runCommand` only when actual execution inside the sandbox is needed, such as running a build or test runner.

Direct hooks and inline checks are valid without test files or a test framework. Vitest is optional; `createVitestCheck` is a convenience when using Vitest, not a requirement for every scenario. Do not add test files, browser infrastructure, or dependencies just because a helper exists. See the [direct hook example](../packages/agent-eval/docs/references/checks.md#direct-hooks).

For a scenario that uses Vitest, `createVitestCheck` reports one outcome per assertion:

```ts
import {createVitestCheck, defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  description: 'Evaluate whether the agent can add search to an existing application',
  checks: [
    createVitestCheck({
      name: 'tests',
      configPath: 'vitest.config.scenario.ts',
      testPaths: ['scenario.test.ts'],
    }),
  ],
})
```

Files listed in a check's `files` option are withheld from the agent's initial workspace and copied in before that check runs.

`createVitestCheck` lists the config and test paths in `files` automatically. Pass an optional `files` array to include additional private files or directories, such as `files: ['helpers/setup.ts', 'fixtures']`. These paths are also withheld and copied in before the check runs, but are not used as test filters. Use paths relative to the scenario directory and install Vitest in the scenario. The helper runs `npx vitest run` with those test filters and the supplied config, selecting a JSON reporter without requiring reporter settings in the config. Each assertion's full name becomes its outcome ID; pending, todo, and skipped assertions become skipped outcomes. Unexpected exits, missing or malformed reports, zero tests, and inconsistent results throw evaluation errors rather than reporting a passing check.

For ESLint grading, use `createESLintCheck` to report one outcome per linted file:

```ts
import {createESLintCheck, defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  checks: [
    createESLintCheck({
      name: 'eslint',
      configPath: 'eslint.config.scenario.js',
      lintPaths: ['src'],
      files: ['helpers/lint-rules.js'],
    }),
  ],
})
```

To check whether an agent requested a specific tool call, use `createToolCallCheck`.
For an attempted skill tool call, match the `skill` argument:

```ts
import {createToolCallCheck, defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Use the feedback skill to review the change.',
  checks: [
    createToolCallCheck({
      name: 'feedback-skill',
      toolName: 'skill',
      matchArguments: {skill: 'feedback'},
    }),
  ],
})
```

This checks only `tool.execution_start`, not permission, execution, successful
completion, or skill activation. A denied skill tool attempt can pass, while a session containing only
`skill.invoked` will not match. To grade skill activation, use a direct check hook
with the selected runner's documented activation event format.

The check evaluates tool execution events from the session, not mentions in the
agent's transcript. A passing result proves only that the matching tool call
was requested, not that it ran or its output was useful.

Install ESLint and any config plugins in the scenario. Use paths relative to the scenario directory and provide at least one lint target in `lintPaths` (files, directories, or globs). The helper withholds the config and optional additional `files`, not the lint targets. It runs `npx eslint` with a JSON formatter and `--max-warnings 0`. Each reported file's path becomes its outcome ID; errors or warnings (including syntax errors) fail that file. Unexpected exits, missing or malformed reports, zero reported files, and inconsistent exit codes throw evaluation errors. Temporary reports are removed after each check, including on failure.

Each ESLint diagnostic becomes an annotation with its message, its rule ID as `context` when available, and a `location` containing the file path and any reported line and column. Files without diagnostics have an empty annotations array.

Checks return either `outcomes` or `measurements`. Outcomes report a `passed`, `failed`, or `skipped` status. Measurements report numeric values, with optional units and a direction such as `higher-is-better` or `lower-is-better`.

Individual outcomes, measurements, and errors may include an optional `annotations` array. Each annotation has a required `message`, optional `context` and `snippet` strings, and an optional `location`:

```ts
return {
  outcomes: [
    {
      type: 'outcome',
      status: 'failed',
      annotations: [
        {
          context: 'Search filters projects by name',
          message: 'Expected one matching project, received three',
          snippet: 'expect(filteredProjects).toHaveLength(1)',
          location: {
            path: 'scenario.test.ts',
            line: 12,
            column: 3,
          },
        },
      ],
    },
  ],
}
```

Annotations are preserved in saved trial results for benchmarks and experiments. Omitted annotations are parsed as an empty array, including when reading older results. Use `message` to describe the result, `context` for supporting text, and `snippet` for relevant source text. Use `location` for a file reference: it requires a nonempty `path` and accepts optional `line` and `column` values as 1-based positive integers. Paths may be relative or absolute and are preserved as provided, without checking, resolving, or copying the referenced file. Context remains free-form descriptive metadata.

Each annotation is self-contained. A UI can render one item per annotation with its own message, context, location, and snippet. Keep details describing the same diagnostic together in one annotation; multiple annotations describe separate diagnostics, not fragments to combine by array position.

`createVitestCheck` collects test locations and includes one annotation per reported failure message, with the assertion's full name as `context`. When there are no failure messages, it includes one annotation using the assertion's full name as `message`. Each annotation uses the suite's file name as `location.path` and includes the test's line and column when reported by Vitest. These locations identify the test declaration, not necessarily the failing statement. Existing outcome IDs and status mapping are unchanged.

### Judges

Judges use a model to evaluate the agent's output against a rubric. They are useful for criteria that are difficult to verify deterministically, such as visual consistency or the clarity of an interaction.

Define judges with the `judges` option. Each judge provides score definitions, along with optional instructions and a model:

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  description: 'Evaluate whether the agent can add search to an existing application',
  judges: [
    {
      name: 'Search interaction',
      description: 'Evaluate how clearly the search feature communicates its behavior',
      model: 'gpt-5.6-luna',
      instructions: 'Evaluate the search labels, feedback, and empty state against the score definitions.',
      scores: [
        {
          value: 0,
          description: 'The search interaction is missing or unclear',
        },
        {
          value: 1,
          description: 'The search interaction is understandable but lacks useful feedback or an empty state',
        },
        {
          value: 2,
          description: 'The search interaction has clear labels, useful feedback, and a helpful empty state',
        },
      ],
    },
  ],
})
```

Judges run before checks and return a score with a rationale and findings. A check can use `getJudgeResult('Search interaction')` inside `checks[].run` to combine a configured judge's result with its own evidence. The judge result is also reported separately.

Check files and judge reference files must stay inside the scenario directory, including after resolving symlinks. Referenced entries must not themselves be symlinks.

### Image

Use `image` to customize the environment where a scenario runs. This is useful when a task needs a different Node.js version, additional system packages, or dependencies installed ahead of time.

If you omit `image`, agent-eval uses its default Node.js image, copies in the scenario files, and runs the default setup to install dependencies and build the starting project.

The default setup uses npm unless the project's `package.json` sets `packageManager` to a versioned pnpm or Yarn release, such as `"pnpm@10.1.0"` or `"yarn@4.6.0"`. Those managers run through Corepack, which the sandbox provides.

#### Use an existing image

Provide an image reference to use as the base for the scenario:

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  image: 'node:26-slim',
})
```

You can also write this as `image: {name: 'node:26-slim'}`. Agent-eval builds its sandbox on that image and copies the scenario files into `/home/sandbox/workspace`.

#### Build from a Dockerfile

Provide a Dockerfile to control how the starting workspace is built:

```ts
import {defineConfig} from '@primer/agent-eval/scenario'

export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  image: {
    dockerfile: 'Dockerfile',
    context: '.',
  },
})
```

Both paths are resolved relative to the scenario directory. Absolute paths are also supported. The build context defaults to the scenario directory when `context` is omitted.

Your Dockerfile is responsible for copying the project into `/home/sandbox/workspace` and preparing it for the agent. Build from the `AGENT_EVAL_BASE_IMAGE` build arg so every scenario shares the same sandbox layers:

```dockerfile
ARG AGENT_EVAL_BASE_IMAGE
FROM ${AGENT_EVAL_BASE_IMAGE}

COPY --chown=node:node . .
RUN npm install \
    && npm run build --if-present
```

Agent-eval sets `AGENT_EVAL_BASE_IMAGE` when your Dockerfile references it, so you cannot set it in `args`. Dockerfiles that do not reference it skip building the sandbox base. The base image already uses `/home/sandbox/workspace` as its working directory and runs as the `node` user. Switch to `USER root` to install system packages, then back to `USER node`.

Use `args` to pass Docker build args. Entries with `undefined` values are omitted, so you can forward optional environment variables. Declare each arg with `ARG` in the stages that use it. Build args are part of the image tag, so different values build different images:

```ts
export default defineConfig({
  prompt: 'Add a search feature that filters the list of projects by name.',
  image: {
    dockerfile: 'Dockerfile',
    args: {
      npm_config_registry: process.env.NPM_REGISTRY,
    },
  },
})
```

```dockerfile
ARG AGENT_EVAL_BASE_IMAGE
FROM ${AGENT_EVAL_BASE_IMAGE}
ARG npm_config_registry
```

Files declared in a check's or judge's `files` option are excluded from the build context so they are not available to the implementation agent.

#### Setup and compatibility

Setting `image` disables the default scenario setup. Install dependencies and build the starting project in your Dockerfile or in a scenario `setup` callback. An explicit `setup` callback also replaces the default setup when `image` is omitted.

Images built from `AGENT_EVAL_BASE_IMAGE`, image references, and the default image all share one sandbox base per Node.js image. For a Dockerfile that uses another base, agent-eval adds its Copilot tools and sandbox configuration on top of the scenario image, which uses more disk space for each scenario. The sandbox expects a Debian-compatible base with `apt-get`, npm, and a `node` user and group with UID/GID `1000`. The `copilot-sdk` runner uses the image's `node`, which must be Node.js `^20.19.0 || >=22.12.0`. It also installs Corepack for pnpm or Yarn selected through `package.json`. The Debian-based official Node.js images are a starting point; Alpine images are not supported by this setup.

## Verify the criterion

Scope verification to the changed criterion and relevant positive and negative evidence. For an event check, confirm that the target event passes and its absence or an unrelated event fails. For an implementation check, confirm the intended starter failure and a representative correct solution, including valid alternatives. Reuse existing tools rather than building a parallel validation harness or testing unrelated fixture behavior. Restore the starter before running an agent.

## CLI

Use the `scenario` subcommand to run a scenario or manage its Docker images. Scenario names are folder names inside `./scenarios`. Use `--scenarios <directory>` to look up scenarios in a different directory.

### Run a scenario

Run an individual scenario:

```bash
agent-eval scenario run 001-agent-scenario
```

Use `--check <check-name>` to select a specific check. To compare models or treatments across scenarios, include them in a benchmark or experiment.

### Build an image

Build a scenario's image without running the agent, checks, or judges:

```bash
agent-eval scenario image build 001-agent-scenario
```

The command uses the scenario's `image` configuration, or the default image when none is configured. It builds the shared sandbox base and the scenario image that trials run in, and does not run scenario `setup` callbacks.

This is useful for checking a Dockerfile before starting an evaluation. Evaluation runs build the scenario image automatically, so this is an optional step. To limit disk usage, each evaluation run tags the images it builds and removes them after each scenario's last trial finishes. Images built with this command or by other runs, and the shared sandbox base, are kept.

To build a scenario from another directory:

```bash
agent-eval scenario image build 001-agent-scenario --scenarios ./fixtures
```

### Remove images

Remove locally tagged images for a specific scenario:

```bash
agent-eval scenario image clean 001-agent-scenario
```

This targets local images with tags matching `agent-eval/scenarios/001-agent-scenario:`, including older builds and sandbox layers added on top of a Dockerfile that uses another base, rather than only the image for the current configuration.

To clean up agent-eval images more broadly, omit the scenario name:

```bash
agent-eval scenario image clean
```

**This targets local scenario, sandbox, sandbox base, and shared tools images across projects.** Cleanup is based on image tags, not the scenarios directory, so `--scenarios` does not limit its scope. Prefer the named command when you only want to clean up one scenario.

### Requirements and help

Image commands require a running Docker daemon but do not require a Copilot token. Running an evaluation also requires `COPILOT_GITHUB_TOKEN` or `--token`.

Use command-specific help to see the available options:

```bash
agent-eval scenario --help
agent-eval scenario image build --help
agent-eval scenario image clean --help
```
