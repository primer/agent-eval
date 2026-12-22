# Rust migration inventory

This is a draft implementation inventory, not a consumer migration guide.
`@primer/agent-eval` remains the supported TypeScript implementation. Nothing
here replaces its exports, binary, configuration, or execution behavior.
The new crates and npm packages are private and unpublished. Changesets tracks
the adapter packages and versions each one with its platform packages, without
publishing or tagging them while they are private.

## Boundaries

| Location                     | Responsibility                                                                                                                                            |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/agent-eval`          | Domain types and declarative configuration parsing. Eventually: planning and workload orchestration, independent of CLI presentation and Node.            |
| `crates/cli`                 | Command parsing, composition, and the `agent-eval` binary. Its library returns stdout, stderr, and exit status; only the binary owns process termination. |
| `packages/agent-eval-native` | Thin N-API config adapter, JavaScript `defineConfig` entrypoints, and platform-specific optional dependency scaffolds.                                    |
| `packages/agent-eval-cli`    | Thin N-API CLI adapter, Node executable, and platform-specific optional dependency scaffolds.                                                             |

Do not mirror the TypeScript file tree. Group Rust modules by domain and resource
ownership as functionality lands. Do not introduce a scheduler or async runtime
until real workload behavior needs it.

## First slice

Implemented:

- Benchmark, scenario-based experiment, benchmark-based experiment, and scenario
  declarative config entrypoints. Rust consumes JSON; Node exposes
  `@primer/agent-eval-native/{benchmark,experiment,scenario}` `defineConfig`.
- Explicit experiment target enum, positive attempt counts, nonblank names and
  paths, default runner selection, unique runner/capability/scenario/treatment
  names, reserved treatment names, and scenario image input.
- Typed config errors retain JSON field paths and source errors. Unknown fields,
  malformed/trailing JSON, unsupported checks/judges, and callback values fail
  instead of being silently discarded.
- Native `agent-eval config <benchmark|experiment|scenario> <file.json>` prints
  parsed config. Relative and absolute config filenames work. The Node CLI adapter
  loads `.cjs`, `.js`, `.mjs`, and `.ts` config modules and selects their named
  or default export before sending declarative JSON to the Rust parser.
- Command scaffolds for benchmark/experiment run, plan create/run, merge,
  scenario run and images, sandbox images, and agent setup. Help works; unported
  commands return a TODO error and exit status 1 without starting workloads.
  Argument errors return 2. Help/version return 0.
- N-API bindings for both crates; macOS, Windows MSVC, and Linux glibc/musl
  optional packages for x64/arm64. Local builds load from `dist`; package loading
  retains the underlying loader error. Unsupported targets fail explicitly.

Native Turbo build caching is disabled while the platform build pipeline is
unfinished: a cache key must distinguish OS, architecture, and libc before
sharing host-specific binaries. Cargo still reuses its compilation cache.

Try the scaffold from the repository:

```sh
mise install
pnpm exec turbo run build --filter=@primer/agent-eval-cli
cargo run -p agent-eval-cli -- --help
cargo run -p agent-eval-cli -- config scenario ./scenario.json
node packages/agent-eval-cli/bin/agent-eval.js --help
```

Example Node config (using the new, unpublished entrypoint):

```ts
import {defineConfig} from '@primer/agent-eval-native/experiment'

export default defineConfig({
  name: 'instructions',
  description: 'Compare instructions for a UI task',
  models: [{name: 'gpt-5.4', reasoningEfforts: ['high']}],
  scenarios: ['button'],
  treatments: [{name: 'instructions'}],
})
```

This parses metadata only; it cannot yet run the experiment. Setup callbacks
are intentionally unsupported, not approximated as command strings.

## Parity catalog

Paths below are relative to `packages/agent-eval/src` unless stated otherwise.
“TODO” is unfinished work, not a promise of file-for-file translation.

| Area                          | TypeScript source / contract                                                              | Rust status and remaining work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :---------------------------- | :---------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Config entrypoints            | `benchmark/config.ts:47–82`, `experiment/config.ts:66–75`, `scenario/config.ts:99–177`    | Declarative subset implemented. TODO: complete schema parity, including allowed extra fields versus strict configs, nullable/undefined semantics, and richer check/judge inputs. Nonblank strings and strict unknown-field rejection are intentional draft differences.                                                                                                                                                                                                                                                              |
| Models and runners            | `model.ts`; `copilot-runner.ts:9–32`                                                      | Runner values, uniqueness, and default implemented. TODO: shared model registry, per-model effort constraints, expansion/default efforts, and compatibility tests. Model names currently accept any nonblank string; global effort names are parsed but not checked against a model.                                                                                                                                                                                                                                                 |
| Config module discovery       | `host.ts:9–14`, `experiment/list.ts:15–19,51–69`, `scenario/load.ts:34–40`                | Explicit file loading implemented in the Node CLI adapter: `.ts`, `.js`, `.mjs`, `.cjs`, and named/default exports. TODO: name-based and ordered directory discovery. The standalone Rust CLI accepts explicit JSON files only. Decide how invalid configs are reported rather than copying warning-and-skip behavior.                                                                                                                                                                                                               |
| JavaScript callbacks          | `treatment.ts:11–19,49–57`; `scenario/config.ts:103–107`                                  | TODO: retain callbacks in Node, pass stable handles into Rust, and await invocations through a safe asynchronous N-API bridge. Define callback lifetime, rejection, cancellation, and disposal. Never serialize functions or discard their failures.                                                                                                                                                                                                                                                                                 |
| Scenario loading and images   | `scenario/config.ts:111–161`, `scenario/load.ts:43–58`                                    | Rust scenario image builds resolve scenario, Dockerfile, and context paths; package the TypeScript-equivalent ignored files; generate Default/Reference Dockerfiles; pass build args; and compute fixture-verified deterministic tags. The Node CLI loads `.ts/.js/.mjs/.cjs` scenario modules; standalone Rust uses `scenario.config.json`. TODO: checks/judges, setup callbacks, scenario run/clean, and full sandbox/tools image builds.                                                                                          |
| Discovery APIs and domain IDs | `index.ts:1–17`                                                                           | TODO: `get`/`list` APIs, stable benchmark/experiment/scenario/treatment identities, loaded-domain types, and Node API adapters.                                                                                                                                                                                                                                                                                                                                                                                                      |
| Planning                      | `plan.ts:39–92`; `benchmark/plan.ts`, `experiment/plan.ts`, `scenario/plan.ts`            | TODO: trial expansion, control/benchmark treatment composition, model/runner matrices, attempts, deterministic saved plans, selection, sharding, and manifest compatibility. Plans must be separate from execution effects.                                                                                                                                                                                                                                                                                                          |
| Workload orchestration        | `plan.ts:117–231`                                                                         | TODO: independently bounded agent/container/image work, per-run ownership, retry policy, cancellation, draining, cleanup, and observable progress. No execution engine exists yet.                                                                                                                                                                                                                                                                                                                                                   |
| Sandbox and host adapters     | `host.ts:9–14`; `sandbox/types.ts`                                                        | Scenario image builds use a small Bollard Docker adapter and tar context packer. Rust reuses the newest local TypeScript-compatible sandbox base whose sandbox/base-parent labels match the configured base, and the newest local `agent-eval/tools` image for fallback sandbox layers. It does not pull or build those shared images; a missing prerequisite fails with a `sandbox image build` instruction. TODO: general filesystem/archive/process/container adapters, cancellation, limits, and full sandbox/tool image builds. |
| Trial stages                  | `trial/run.ts:79–136`                                                                     | TODO: setup, task, verification, judges, capture, save, stage-specific failures, resumability policy, artifacts, and partial results. Preserve evaluation failures as data rather than conflating them with infrastructure failures.                                                                                                                                                                                                                                                                                                 |
| Agent execution               | `copilot-cli.ts`, `copilot-sdk.ts`; `copilot-runner.ts:34–41`                             | TODO: CLI/SDK adapters, session events, token handling, telemetry, usage, and cancellation. Keep Node-only SDK integration at the adapter boundary if needed.                                                                                                                                                                                                                                                                                                                                                                        |
| Checks and judges             | `index.ts:18–19`, `scenario.ts:3–11`                                                      | TODO: outcome/measurement/error domain types, check callbacks, ESLint/Vitest/tool-call helpers, judge prompts/parsers, and SDK message helpers. Nonempty checks/judges currently return an unsupported-feature error.                                                                                                                                                                                                                                                                                                                |
| Results and reports           | `index.ts:4–11,20–23`                                                                     | TODO: output schemas, legacy defaults, atomic saving, merging shards, attempt aggregation, summaries, comparisons, and reports. Preserve stored-result compatibility independently of Rust's internal types.                                                                                                                                                                                                                                                                                                                         |
| CLI                           | `cli.ts:13–46`; package `docs/references/cli.md`                                          | `scenario image build <name> [--scenarios <directory>]` builds images from Rust JSON configs or Node-loaded JS/TS configs. `scenario image clean`, `scenario run`, and other workload commands remain explicit TODO failures. The CLI library returns output and status without exiting its host.                                                                                                                                                                                                                                    |
| UI                            | `ui/`; `cli.ts:21–26`                                                                     | TODO: decide whether the UI remains TypeScript and consumes a stable Rust-backed API. No UI migration in this slice.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Packaging and CI              | New package `npm/` manifests; root `Cargo.toml`, `turbo.json`, `.github/workflows/ci.yml` | Host builds, Rust tests/lint/format, and native tests wired. TODO: platform build/test matrix, artifact staging with `napi artifacts`, binary provenance/signing, npm publication, version synchronization, install smoke tests, and clean-package tests without local `dist`. Platform manifests are scaffolds; no prebuilt binaries are committed or published.                                                                                                                                                                    |

## Rust scenario image builds and tracing

The Rust CLI intentionally does not build or pull the shared tools and sandbox
base images. Default/reference scenarios and Dockerfiles that use
`AGENT_EVAL_BASE_IMAGE` require a locally available sandbox base with the
TypeScript labels and matching parent image. A custom Dockerfile that does not
inherit that base requires a locally available `agent-eval/tools` image for the
fallback sandbox layers. If either prerequisite is missing, build it with the
TypeScript `npx agent-eval sandbox image build` command and retry. Existing
matching images are reused; cleanup after an unsuccessful build only removes a
tag whose private build-owner label matches that attempt.

The Docker API uses Bollard's default BuilderV1 (the legacy builder), matching
the current TypeScript implementation. BuildKit-only instructions such as
`RUN --mount` and secret mounts are unsupported. Scenario tags use the same
Dockerfile, resolved context path, and sorted build-argument inputs as
TypeScript; context contents are not part of the tag hash, so each request
rebuilds with Docker's cache disabled instead of treating an existing tag as
current. The Rust implementation currently chooses the newest local
sandbox-base/tools images that match these names and labels rather than
building a new shared-image version.

Library spans are emitted without installing a global subscriber. The Rust
binary and N-API CLI adapter initialize a stderr subscriber once. Set
`AGENT_EVAL_LOG` (preferred) or `RUST_LOG` to an EnvFilter; the default is
warnings and errors. For example:

```sh
AGENT_EVAL_LOG=agent_eval=debug,agent_eval_cli=debug npx agent-eval scenario image build 000-custom-image
```

Build progress is traced with build-argument names only; known argument values
are redacted from Docker progress messages. Output remains text; JSON log
formatting is future work.

## Error and orchestration direction

The current runner already waits for all trials before cleaning images
(`plan.ts:157–158,209`), owns each sandbox with `await using`
(`plan.ts:184–187`), and releases acquired image entries in `finally`
(`plan.ts:202–204`). Preserve these guarantees. Better orchestration is not a
license to abandon sibling work or destroy resources still in use.

The next execution slice should establish these contracts before implementing
concurrency:

- Separate parse/load errors, infrastructure failures, evaluation outcomes,
  cancellation, and presentation failures. Include run/trial/stage context and
  retain source chains; never log tokens or full sensitive configs.
- Own resources at the run/attempt boundary. Handle partial acquisition and
  explicit asynchronous cleanup; Rust `Drop` alone cannot guarantee async
  container disposal. Report cleanup failures alongside the primary failure.
- Bound admitted work as well as active work. Acquire image/build resources
  before container slots; avoid lock/permit cycles and unbounded spawned tasks.
- Stop admitting work on cancellation, signal running work, drain it, then
  clean up only resources owned by this run. Define timeout/escalation policy.
- Define retryable stages and repeated effects explicitly. The current retry
  wraps an entire attempt (`plan.ts:163–205`); changing this requires focused
  tests for setup, agent invocation, artifact writes, and cleanup.
- Keep failed check outcomes as evaluation data. Callback rejection and failed
  infrastructure need explicit error policy; missing telemetry is not zero cost.

## Verification gates for subsequent slices

Use observable contracts, not identical module layouts, as the parity target.
Add focused positive and negative tests as each TODO lands.

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo nextest run --workspace --locked
cargo test --workspace --doc --locked
pnpm exec turbo run test -- --run --project=agent-eval-native --project=agent-eval-cli
pnpm exec turbo run lint lint:npm type-check
```

Before routing any existing consumer to Rust, add differential config/plan
fixtures, persisted-output compatibility tests, controlled workload failure and
cancellation tests, and installed-package smoke tests on every supported target.
Only then write a versioned consumer migration guide and decide release names.
