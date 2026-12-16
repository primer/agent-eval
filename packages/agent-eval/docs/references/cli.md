# CLI

**Use when:** selecting a command, checking flags, or diagnosing execution errors.

## Contract

Run from your evaluation project's root with `npx agent-eval`. Names are
configuration filenames without extensions for benchmarks/experiments and
folder names for scenarios, not display names or paths to `.ts` files.
Use a fresh output directory per run. Evaluation runs require Docker and
`COPILOT_GITHUB_TOKEN` or `--token`; planning and merge do not require a token.
Image commands require Docker but not a Copilot token.

## Commands

| Command                         | Purpose                                       |
| :------------------------------ | :-------------------------------------------- |
| `agent setup`                   | Set up agent instructions                     |
| `benchmark run <name>`          | Run a benchmark directly                      |
| `benchmark plan create <name>`  | Write a benchmark plan                        |
| `benchmark plan run`            | Execute a saved benchmark plan                |
| `benchmark merge`               | Merge benchmark shard results                 |
| `experiment run <name>`         | Run an experiment directly                    |
| `experiment plan create <name>` | Write an experiment plan                      |
| `experiment plan run`           | Execute a saved experiment plan               |
| `experiment merge`              | Merge experiment shard results                |
| `sandbox image build`           | Build the shared sandbox image                |
| `scenario run <name>`           | Run one scenario                              |
| `scenario image build <name>`   | Build a scenario sandbox image                |
| `scenario image clean [name]`   | Remove local agent-eval images                |
| `ui`                            | Start the unstable UI (requires `ui-command`) |

Use singular `agent`, `benchmark`, `experiment`, `sandbox`, and `scenario` command groups.
There is no CLI scaffolding command; create files with the appropriate
`defineConfig` helper.
Do not use legacy top-level `--experiment`, `--output`, or `--artifacts` flags.

```sh
npx agent-eval --help
npx agent-eval agent setup --help
npx agent-eval experiment run --help
npx agent-eval benchmark plan create --help
npx agent-eval sandbox image build --help
npx agent-eval scenario run --help
npx agent-eval scenario image build --help
npx agent-eval scenario image clean --help
```

## Agent setup

Run `npx agent-eval agent setup` from the project root after installing the package.
It appends an `## agent-eval` section directing agents to the installed
`node_modules/@primer/agent-eval/docs/AGENTS.md`.
It updates the first existing file in this order: `AGENTS.md`,
`.github/copilot-instructions.md`, or `copilot-instructions.md`. If none exists,
it creates `AGENTS.md`. The section is enclosed in `<!-- BEGIN:agent-eval -->`
and `<!-- END:agent-eval -->` markers. Repeated setup replaces only this block
with the current guidance, preserving surrounding content. Unchanged blocks
and existing unmarked guidance are left alone. Incomplete, reversed, or duplicate
markers cause an error without modifying the file. Setup does not require
Docker or a Copilot token.

## Prebuild the sandbox image

Run `npx agent-eval sandbox image build --output sandbox.tar` once, then
`docker load --input sandbox.tar` on each shard worker before `plan run`.
Workers reuse a loaded image that matches their agent-eval version and base
image; otherwise they build it. `--base-image <image>` selects the Node.js
image (default: package default Node image).

## Options by scope

| Option                            | Scope and default                                    |
| :-------------------------------- | :--------------------------------------------------- |
| `--benchmarks <dir>`              | Benchmark/experiment run/plan and UI; `./benchmarks` |
| `--experiments <dir>`             | Experiment run/plan and UI; `./experiments`          |
| `--scenarios <dir>`               | Run, plan, image build, and UI; `./scenarios`        |
| `--output-dir <dir>`              | Run, plan run, and merge; `./results`                |
| `--output-path <file>`            | Plan create only; `plan.json`                        |
| `--plan-path <file>`              | Plan run only; `./plan.json`                         |
| `--shard <order>/<total>`         | Plan run only; omitted means all trials              |
| `--runner <runner>`               | Scenario run and plan run; see below                 |
| `--check <name>`                  | Scenario run only; selects one configured check      |
| `--copilot-concurrency <n>`, `-c` | Run and plan run; `1`                                |
| `--container-concurrency <n>`     | Run and plan run; `5`                                |
| `--scenario-image-cache-size <n>` | Run and plan run; container concurrency plus one     |
| `--container-memory <size>`       | Run and plan run; no limit                           |
| `--container-cpus <n>`            | Run and plan run; no limit                           |
| `--token <token>`                 | Run and plan run; prefer `COPILOT_GITHUB_TOKEN`      |
| `--log-level <level>`             | Root option; `info`                                  |

Set `AGENT_EVAL_LOG_FORMAT` to choose the log format. It accepts `pretty`
(default, including in CI) or `json` for newline-delimited JSON. Other values
cause a startup error.

```sh
AGENT_EVAL_LOG_FORMAT=json npx agent-eval experiment run my-experiment
```

Concurrency values must be positive integers. Copilot concurrency limits active
sessions; container concurrency limits active trial containers. Both apply per
process, so sharding multiplies the aggregate limits. The scenario image cache
size limits how many scenario images are retained at once; it defaults to
container concurrency plus one. Images build before trials take a container,
so a cache size above container concurrency lets the next images build while
trials run. All three values must be positive integers. Start small.

`--container-memory` and `--container-cpus` limit each trial container.
Memory accepts bytes or a size with a `k`, `m`, or `g` suffix, such as `512m`
or `4g`, and must be at least `6m`. Swap is disabled, so a process that
exceeds the memory limit is killed. The attempt fails and is retried only when
the killed command fails the trial. For example, a killed walkthrough capture
is logged and the trial continues. CPUs accept a decimal number of at least
`0.01`, such as `1.5`. The run fails before building images when the CPU limit
exceeds the CPUs available to Docker or when Docker does not confirm support
for the requested memory, swap, or CPU quota limits on the host. Without these
options, trial containers share the host's resources.

To size these values for a machine, read the resource logs from a run. Each
trial logs `Container resource usage` with its peak memory, memory limit,
out-of-memory kills, and bytes written to the container. Each run then logs
`Host resource usage` with the lowest available memory and free Docker disk
space it sampled, and the peak number of active containers. With Docker
Desktop, host memory does not include the Docker VM.

`--runner` accepts `copilot-cli` or `copilot-sdk`. It selects the backend for a
standalone scenario run (default: `copilot-cli`) and filters trials in an existing
plan (omitted: all configured runners). Configure
`runners` in benchmark and experiment configurations for new runs and plans.
There is no `--model` or `--repeat` option; configure model variants and repeat
commands with unique output directories.

The CLI requires `--token` or `COPILOT_GITHUB_TOKEN` for evaluation runs. Host Copilot
login alone does not satisfy this check. Plan creation and merge do not require
a token. Avoid putting token values on command lines, in logs, or in shell
history.

## Local UI

The `ui` command and its subcommands, including `ui build`, are **unstable** and
disabled by default. Enable the `ui-command` [feature flag](feature-flags.md)
when running the command from your evaluation project's root:

```sh
AGENT_EVAL_FEATURE_FLAGS=ui-command npx agent-eval ui
```

Open `http://127.0.0.1:3000`. The UI lists local benchmarks and loads their
configurations at request time. Only use trusted configurations.

Use `--benchmarks`, `--experiments`, and `--scenarios` to override configuration
directories. Set `PORT` to change the port. The server binds to `127.0.0.1`;
press Ctrl+C to stop it. Browsing does not require Docker or a Copilot token.

## Scenario images

```sh
npx agent-eval scenario image build 001-labels
npx agent-eval scenario image build 001-labels --scenarios ./fixtures
npx agent-eval scenario image clean 001-labels
```

Build uses the scenario's `image` configuration or the default image. It builds
the shared sandbox base and the scenario image that trials run in, including
Copilot tools. It does not run setup callbacks, the agent, checks, or judges. Evaluation runs build images
automatically under run-specific tags and remove them after each scenario's
last trial finishes. They keep manual builds, images from other runs, and the
shared sandbox base; manual builds are optional.

Named cleanup targets local images tagged `agent-eval/scenarios/<name>:`,
including older builds. **Omitting the name also targets all local agent-eval
scenario, sandbox, sandbox base, and tools images across projects.** Cleanup accepts
`--scenarios` but does not use it to restrict removal. It forces image removal
but does not stop running containers.

## Command templates

These are independent examples, not a sequence to execute unchanged. Substitute
existing configuration IDs and paths. The shard command executes only `1/2`;
collect all expected shards and artifacts before using merge, which overwrites
the combined output and removes shard manifests.

```sh
npx agent-eval experiment run comparison --output-dir ./results/comparison-01
npx agent-eval benchmark plan create baseline --output-path ./baseline-plan.json
npx agent-eval benchmark plan run --plan-path ./baseline-plan.json --shard 1/2 --output-dir ./results/baseline-01
npx agent-eval benchmark merge --output-dir ./results/baseline-01
```

See [plans](plans.md) for the complete workflow or
[getting started](getting-started.md) for commands tied to a runnable fixture.

## Verify

Match the requested command against installed `--help`. After planning, inspect
trial combinations. After execution, read trial-level results rather than
inferring quality from exit status. After merge, confirm coverage against the
intended plan and verify all result paths resolve.

## Troubleshooting

| Symptom                           | Check                                                                                                                |
| :-------------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| Configuration not found           | Filename ID, working directory, directory flags, export name, and earlier schema warnings                            |
| Scenario missing                  | Both `package.json` and `scenario.config.ts` exist in the selected scenario directory                                |
| Config import fails               | Host dependency installation, Node version, import paths, and unresolved `workspace:*` references                    |
| Docker connection fails           | Docker daemon is running and accessible to the current user                                                          |
| Dependency/setup failure          | Fixture installs with npm independently; pinned packages and endpoints are reachable inside Docker                   |
| Build fails before implementation | Starting fixture is buildable; setup did not break it                                                                |
| Token missing or access denied    | Runtime token is supplied and authorized for Copilot and selected models                                             |
| Unsupported model/effort          | Installed package's model types, not a guessed provider model name                                                   |
| Check throws or reports no tests  | Private files were listed, test dependencies exist, reporter writes the expected file, and config includes the tests |
| Checks fail but command completed | Read trial outcomes; command completion is not a quality pass                                                        |
| Judge error                       | Valid report, configured score, accessible evidence, and judge model access                                          |
| Merge fails                       | Every referenced trial file and artifact directory was collected with consistent paths and IDs                       |

Inspect failures before rerunning. Keep infrastructure failures separate from
treatment results. Never silently substitute an empty grader, remove a failing
criterion, or count an incomplete run as success.
