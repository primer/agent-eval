# @primer/agent-eval

## 0.25.0

### Minor Changes

- 9ee5dee: Log each trial's container memory peak, memory limit, out-of-memory kills, and disk writes, and a run summary of the lowest available host memory and free Docker disk space, to help size container concurrency.
- 796cf39: Add `--container-memory` and `--container-cpus` options to limit the memory and CPUs of each trial container.
- 47fe791: Write human-readable logs in CI by default. Set `AGENT_EVAL_LOG_FORMAT=json` to keep JSON logs. See the [migration guide](https://github.com/primer/agent-eval/blob/main/packages/agent-eval/docs/migrations/ci-log-format.md).
- e1705d5: Set `attempts` in benchmark and experiment configs to repeat each trial combination and report Pass@k and Pass^k, including after merging shards.
- e502cb6: Add `agent-eval sandbox image build` to prebuild the shared sandbox image and save it with `--output` for `docker load`. Runs reuse a loaded sandbox image instead of building it again.
- 883a2e9: Add `createToolCallCheck` to verify whether a tool call was requested during a
  session.

  Custom check hooks receive session `messages` for event-based criteria, with
  `isMessageType` exported to narrow known event payloads.

### Patch Changes

- c8abfa4: Fix Copilot CLI trials failing when an `assistant.message` event omits a tool request `type`, `interactionId`, or `turnId`.

## 0.24.0

### Minor Changes

- 814ad11: Add support for `gpt-6.3-astra` in benchmarks, experiments, and judges, with `low`, `medium`, `high`, `xhigh`, and `max` reasoning efforts.

## 0.23.0

### Minor Changes

- 371dc32: Log free disk space, image removal details, and a Docker inventory at debug level to help diagnose disk pressure during runs.

### Patch Changes

- a3f1582: Recover from Docker disk pressure by evicting this run's idle images before retrying an image build.
- 3bd3ea0: Build scenario images while other trials run, so builds no longer reduce container concurrency.
- a06d028: Remove all layers of scenario images after use so long runs no longer run out of disk space.
- 4b64635: Keep trial results when Copilot usage file cleanup fails, and include stderr in command error messages.

## 0.22.0

### Minor Changes

- 5d91b0b: Limit how many Docker scenario images are retained during runs to reduce disk usage. The cache defaults to container concurrency plus one; use `--scenario-image-cache-size` to override it.

### Patch Changes

- 23f58f0: Fix missing visual walkthroughs when the separate capture model is unavailable by using the trial's configured model.

## 0.21.0

### Minor Changes

- 9865a2e: Reduce sandbox image size by running the `copilot-sdk` runner with the scenario image's Node.js. Custom images used with this runner must provide Node.js `^20.19.0 || >=22.12.0`. See the [migration guide](https://github.com/primer/agent-eval/blob/%40primer/agent-eval%400.21.0/packages/agent-eval/docs/migrations/custom-image-node.md).
- 42d2e98: Share sandbox layers across scenarios to reduce Docker disk usage. Default and image reference scenarios build on a shared sandbox base, and custom Dockerfiles can build `FROM ${AGENT_EVAL_BASE_IMAGE}` to share it too. Dockerfiles that use another base continue to work. See the [migration guide](https://github.com/primer/agent-eval/blob/%40primer/agent-eval%400.21.0/packages/agent-eval/docs/migrations/shared-sandbox-base.md).

### Patch Changes

- c16bc25: Remove each scenario's images after its last trial finishes so that evaluation runs no longer fill the disk as they progress through scenarios. Runs that share a Docker daemon keep each other's images.
- 028b8d6: Report failed scenario and sandbox image builds when they happen instead of failing later with a missing image error.

## 0.20.0

### Minor Changes

- b8d28bb: Add `args` to scenario `image` config to pass Docker build args to scenario image builds

### Patch Changes

- e97a1dd: Build the sandbox tools image without downloading packages from npm

## 0.19.0

### Minor Changes

- 3709708: Add support for Claude Fable 5.2 in benchmarks, experiments, and judges with low, medium, high, xhigh, and max reasoning efforts.
- b907feb: Add support for `gemini-4-neon` in benchmarks, experiments, and judges with `low`, `medium`, `high`, and `xhigh` reasoning efforts.
- 1c78a38: Add support for `gpt-6.2-astra` and `gpt-6.2-sol` with `low`, `medium`, `high`, `xhigh`, and `max` reasoning efforts.
- 15811dc: Include per-session OpenTelemetry trace files in trial artifacts for Copilot CLI and SDK runs, judges, and walkthrough capture, with message-content capture disabled.
- c8abdd7: Add support for Copilot Fusion in benchmarks, experiments, and judges with `standard`, `high`, and `max` tiers.

## 0.18.1

### Patch Changes

- 0f23c94: Fix Copilot plugin installation when the CLI is not on the sandbox PATH.

## 0.18.0

### Minor Changes

- 34971c4: Add createESLintCheck to @primer/agent-eval/scenario to run ESLint with private grading configuration and report one outcome per linted file, failing on errors or warnings.
- 61d3233: Add optional `annotations` arrays to check outcomes, with a required `message` and optional `context` and `snippet`, preserved in benchmark and experiment trial output. Vitest checks include each assertion's full name and test file in the outcome annotations.
- 61d3233: Add optional `annotations` arrays to check measurements, with a required `message` and optional `context` and `snippet`, preserved in benchmark and experiment trial output.

## 0.17.0

### Minor Changes

- ccc32c4: Add `agent-eval agent setup` to append recommended agent guidance to an existing instruction file, or create `AGENTS.md` when none exists.
- ea936e2: Add support for experiment `ui` cli command behind `ui-command` feature flag
- 23c0526: Add optional `include` and `ignore` arrays to local Copilot plugin sources to select or exclude files, directories, and glob matches before copying them into the sandbox, including local marketplace sources. Omit `include` to select the entire source, or pass `[]` to select nothing; `ignore` takes precedence over `include`.

## 0.16.0

### Minor Changes

- 7d2716c: Add an optional `files` option to `createVitestCheck` for additional private files or directories needed by the check, without adding them to Vitest's test filters.

## 0.15.0

### Minor Changes

- 11a3809: Add support for scenarios that declare pnpm or Yarn in `packageManager`.
- 404ce12: Add createVitestCheck to @primer/agent-eval/scenario to run Vitest checks and report an outcome for each test assertion.
- bf93ae6: Ship version-matched agent documentation with the package. Add `When working with agent-eval, first read node_modules/@primer/agent-eval/docs/AGENTS.md.` to your project's `AGENTS.md`, or use the agent-eval skill to load the installed package docs.

## 0.14.0

### Minor Changes

- a47973c: Add support for `glob` on `Sandbox` to support matching files in a sandbox by glob patterns

### Patch Changes

- b646a18: Fix declaration emission for benchmark, experiment, and scenario configurations without requiring consumers to depend directly on Zod.

## 0.13.0

### Minor Changes

- 72742af: Require `runner` on parsed experiment and benchmark trial outputs. Legacy output
  files without a runner default to `copilot-cli` when parsed. Consumers constructing
  trial output objects directly must include `runner: 'copilot-cli'` or
  `runner: 'copilot-sdk'`.
- a5d1340: Add support for running benchmark experiments with the `benchmark` option.

  Calls to `getExperiment` and `listExperiments` now require `benchmarksDirectory`,
  including when loading only scenario-backed experiments.

### Patch Changes

- 922afff: Fix output-token totals for Copilot CLI and SDK trials by collecting usage
  statistics instead of relying on message events that no longer include token
  counts. Preserve compatibility with older session output.
- 7fd247f: Validate manifest consistency through schemas before loading configurations or
  trial artifacts. Reject metadata IDs that differ from their manifest keys,
  duplicate benchmark capability scenario IDs, and conflicting metadata across
  benchmark result shards. Duplicate trial IDs and other merge conflicts now report
  schema errors with field paths.

## 0.12.0

### Minor Changes

- 0f60142: Add support for runners option to benchmarks
- 5098fab: Add support for `claude-haiku-5.5` in benchmarks, experiments, and judges with `low`, `medium`, `high`, `xhigh`, and `max` reasoning efforts.
- 0f60142: Add support for inline scenarios to benchmark capabilities
- bc7c406: Add the Sandbox type as an export to @primer/agent-eval
- bc7c406: Add Logger type as an export in @primer/agent-eval

## 0.11.0

### Minor Changes

- 17d323f: Add support for `gpt-6.1-sol` in benchmarks, experiments, and judges with `low`, `medium`, `high`, `xhigh`, and `max` reasoning efforts.

## 0.10.0

### Minor Changes

- 86f7717: Update evaluation sandboxes to Copilot CLI 1.0.89 and Node.js 26.10.0.
- 4bd54d3: Add support for `claude-sonnet-5.5` in benchmarks, experiments, and judges with `low`, `medium`, `high`, `xhigh`, and `max` reasoning efforts.

## 0.9.0

### Minor Changes

- b0e36fa: Add support for `gpt-6-sol`, `gpt-6-luna`, and `claude-opus-5.5` with `low`, `medium`, `high`, `xhigh`, and `max` reasoning effort.
- d1aa8c7: Include AI usage credits in agent-session statistics when Copilot reports usage totals. Trial summaries aggregate credits as `aiCredits`, and benchmark and experiment reports compare the total against control. Older results without credit information remain supported and report `N/A`.

## 0.8.0

### Minor Changes

- 773764a: Add support for "image" config option to scenarios for configuring custom docker images

## 0.7.1

### Patch Changes

- 2449149: Update TypeScript declarations for benchmark, experiment, and scenario configs to be portable

## 0.7.0

### Minor Changes

- 4cea504: Add support for Claude Fable 5, Claude Fable 5.1, and GPT-6 Astra in benchmarks,
  experiments, and judges, with low, medium, high, xhigh, and max reasoning efforts.

### Patch Changes

- 7396a79: Fix missing `memfs` runtime dependency so the package can be used without installing development dependencies.

## 0.6.1

### Patch Changes

- 14bed90: Artificial bump to sync docs to npm and bring in skills to git tag

## 0.6.0

### Minor Changes

- 28c6103: Update agent-eval cli to a sub-command based setup instead of flags based
- 28c6103: Add support for LLM-as-a-judge through the new "judges" option in scenario config files
- dd82d90: Add support for both Copilot SDK and Copilot CLI through the `-runner copilot-sdk|copilot-cli` option
- 28c6103: Add support for deterministic checks through the new "checks" option in scenario config files. This replaces the previous scenario.test.ts and scenario.browser.test.ts conventions

## 0.5.0

### Minor Changes

- c9d33ed: Add benchmark configuration, discovery, execution, and output APIs through `@primer/agent-eval/benchmark` and explicitly named package-root exports. The CLI can now select and run benchmarks from a benchmarks directory.
- c02b5e6: Add durable plan creation, replay, deterministic sharding, and result merging to the CLI and public package API.
- c9d33ed: Move experiment APIs to `@primer/agent-eval/experiment`, replacing `findExperiment`, package-root `run`, and package-root `defineConfig` with `getExperiment`, `runExperiment`, and `defineExperimentConfig`. Remove the legacy experiment loading helpers in favor of `getExperiment` and `listExperiments` with explicit source directories.
- b6c4aca: Add support for LLMs-as-a-judge in scenarios with the "judges" config
- c9d33ed: Add `ExperimentConfigSchema` and update experiment configuration to use model variants, the new treatment API, and the new sandbox interface. Scenarios continue to support IDs and `{path, name?}` entries through the exported `ExperimentScenarioConfig` and `InlineScenarioConfig` types.
- c9d33ed: Move scenario APIs to `@primer/agent-eval/scenario`, replacing `defineScenario`, `findScenario`, and `ResolvedScenario` with `defineConfig`, `getScenario`, and `Scenario`. Add scenario schemas and remove the legacy `@primer/agent-eval/scenarios` entry point and `loadScenarioDirectory`.
- c9d33ed: Replace `createAgentEvalOutput`, `parseAgentEvalOutput`, `AgentEvalOutput`, and `AgentEvalOutputResult` with the experiment `output` and `deserialize` helpers, `ExperimentOutput`, and `TrialResult`. Experiment output now uses keyed maps, model variants, per-session agent metrics, and directory-oriented artifact fields.
- c9d33ed: Add package-root trial and treatment schemas, types, execution helpers, and comparison helpers, replacing `TreatmentResult` with `TrialResult`. Trials continue to run optional Playwright browser tests and combine them with standard scenario test results.
- c9d33ed: Add `@primer/agent-eval/sandbox` for sandbox runtimes, configuration, constants, and the plugin and MCP types previously exported from the experiment entry point. Replace the concrete `Sandbox` class with the `Sandbox` interface plus `SystemSandbox` and `VirtualSandbox`.
- e500d81: Add support for walkthrough artifacts in agent-eval output
- c9d33ed: Replace `ExperimentModelConfig`, `ModelInfo`, and `resolveModelConfigs` with model variant configuration, schemas, and expansion helpers. Low-level model helpers and types are no longer exported from the package root or experiment entry point.
- c9d33ed: Update scenario discovery to support explicit hosts, skip template directories, and recognize `browser.test.ts`. Inline scenario paths remain supported without package discovery requirements and continue to recognize `scenario.browser.test.ts`.
- c9d33ed: Add `--output-dir` for portable experiment and benchmark bundles with artifact and walkthrough paths relative to `output.json`. Remove `--artifacts` and derive the artifact directory from `--output-dir` or the directory containing `--output`.
- c9d33ed: Remove the `@primer/agent-eval/cli` package entry point. Use the `agent-eval` executable for CLI usage and the package root or API entry points for programmatic usage.

### Patch Changes

- 0e49dbf: Prebuild and reuse a local sandbox image from the configured `--docker-image` base, and remove active sandbox containers when an evaluation process receives SIGINT or SIGTERM.
- c9d33ed: Accept sub-agent `user.message` events without `agentMode` and preserve their routing fields. Collect output token counts from `model.message` events while retaining compatibility with older Copilot output.
- c9d33ed: Exclude the temporary `agent-browser` walkthrough skill from downloaded trial artifacts.
- c9d33ed: Compare benchmark test success rates instead of passed-test totals and report equal metrics as a 0% change.

## 0.4.0

### Minor Changes

- bd4eb9a: Add support for installing Copilot plugins in sandbox treatments.

## 0.3.0

### Minor Changes

- fdbb330: Add support for optional scenario browser tests powered by Vitest and Playwright.

## 0.2.0

### Minor Changes

- a49df87: Add an optional description to scenario configuration.

## 0.1.0

### Minor Changes

- c2388a9: Add support for running experiments with Claude Opus 5.
