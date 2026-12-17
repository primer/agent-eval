# Trials and results

**Use when:** reading a completed evaluation, diagnosing failures, or comparing
treatments. Each trial has its own ID, sandbox, execution, and evidence.

## Contract

| Item                        | Rule                                                                       |
| :-------------------------- | :------------------------------------------------------------------------- |
| Trial identity              | Scenario, treatment, model variant, runner; also capability for benchmarks |
| Benchmark/experiment output | `output.json` manifest with `trials` mapping IDs to relative file paths    |
| Trial result location       | `artifacts/<trial-id>/<trial-id>.json`                                     |
| Scenario output             | `{id, results}`, with embedded results rather than a trial-file manifest   |
| Quality evidence            | Check outcomes/measurements and judge results, not command exit alone      |

## Lifecycle

1. Copy the fixture, withhold evaluation files, and install its dependencies.
2. Run shared setup, treatment setup, and the fixture's build if present.
3. Run the implementation agent with the scenario prompt.
4. Restore check files and execute checks.
5. Run judges against their rubrics.
6. Attempt visual walkthrough capture, then save artifacts.

The pre-task build does not verify the agent's finished implementation.
Configure a check for that. The walkthrough is additional review evidence, not
a replacement for checks or judges. Capture is attempted even for non-UI
projects and can be unavailable.

## Read a result bundle

Benchmark and experiment output directories contain:

```text
output.json
artifacts/
  <trial-id>/
    <trial-id>.json
    ...saved workspace, configuration, and walkthrough files
```

`output.json` is a manifest. Its `trials` object maps IDs to relative trial JSON
paths, not embedded trial results. It includes scenario and treatment metadata;
benchmark and benchmark-backed experiment output also include capability metadata.

Resolve each trial file path relative to the output directory. Trial files
include model, runner, treatment/scenario identifiers, checks, judges, agent
sessions, walkthrough information, and artifact locations. Preserve the whole
bundle when sharing or archiving. Embedded artifact paths can be absolute;
do not assume every metadata path relocates automatically.

Benchmark-backed experiment trials include `capabilityId`. The package root
exposes `parseExperimentTrialOutput(json, capabilities)` to check membership
against the bundle's capability map. Scenario-only and legacy experiment
bundles default to an empty capability map; missing historical membership is
not inferred.

Standalone `scenario run` writes a different output: `{id, results}`, with
entries containing `trial: {id}` and an embedded `result`. Do not parse it as a
benchmark/experiment manifest.

The package root exposes schemas including `BenchmarkOutputFileSchema`,
`BenchmarkTrialOutputSchema`, `ExperimentOutputFileSchema`, and
`ExperimentTrialOutputSchema`, plus discovery and reporting helpers. Use these
public exports rather than assuming all result shapes are interchangeable.

## Attempt reliability

Set `attempts: 5` in a benchmark or experiment config to run each combination
five times. Each attempt is a separate trial with a fresh sandbox and its own
artifact directory. Execution retries are not additional samples. Repeated
trial files include `attempt: {groupId, index, total}`, with a one-based index.
Single-attempt and older records omit this field.

For repeated runs, the CLI reports reliability separately for each scenario,
treatment, model variant, runner, and capability (when applicable), for every
`k` from `1` to the configured attempt count. Following
[Philipp Schmid's formulas](https://www.philschmid.de/agents-pass-at-k-pass-power-k),
with `n` attempts and `c` passes:

- **Pass@k** estimates at least one success: `1 - C(n - c, k) / C(n, k)`,
  where `C` is the binomial coefficient.
- **Pass^k** estimates success on all `k` independent attempts: `(c / n)^k`.

An attempt passes if it has at least one passing check outcome and no failing
outcomes. Skips, measurements, and judge scores do not define success. A check
error or the absence of any pass/fail outcome makes the attempt unscored.
The report shows `N/A` for estimates until every attempt in the group is present
and scored. Run `benchmark merge` or `experiment merge` to report across shards.

## Agent sessions

Sessions record messages, turns, output tokens, premium requests, AI credits, API duration,
session duration, and tool call counts. Judge outputs have their own sessions.
Use session evidence to establish whether a skill or tool was actually used,
not simply installed.

Copilot sessions also write OpenTelemetry traces locally as JSON Lines files.
Each implementation, judge, and walkthrough session gets a separate
`otel-<uuid>.jsonl` file, saved under `artifacts/<trial-id>/.copilot/` in the
directory identified by `artifacts.copilotConfigDirectory`. Both the CLI and SDK
runners collect traces; no collector or additional configuration is required.
Message-content capture is disabled. Traces can still contain operational
metadata, so review them before sharing. Older result bundles have no trace files.

`aiCredits` is optional: older sessions and responses without usage totals omit
it rather than reporting zero. When available, it is the latest session-wide
`totalNanoAiu` from usage checkpoints or shutdown, divided by 1,000,000,000.
These totals already include subagents; do not sum cumulative checkpoints or
add subagent totals again. Premium requests remain a separate metric.

Trial summaries aggregate `aiCredits` across sessions and reports compare the
total with control alongside other usage metrics. The summary total is `null`,
reported as `N/A`, when no session recorded usage totals.

Implementation-session usage is not automatically a full evaluation bill:
judges, walkthrough capture, setup, and container execution also have costs.
Keep usage units explicit and do not translate them into money without a
verified pricing basis.

## Verify

- Confirm the result IDs and dimensions match the planned trial selection.
- Resolve every trial file and inspect checks, judge findings, and artifact paths.
- Distinguish failed assertions, skipped assertions, evaluator errors, and
  unavailable walkthroughs. Do not aggregate them as equivalent failures.
- Support causal explanations with saved workspace and session evidence.

Compare like-for-like scenario/model/effort/runner groups across treatments.
For benchmark-backed experiments, CLI reports include capability totals under
each treatment. Compare scenario/model groups within the same capability;
shared scenarios are reported separately for each capability.
Look at granular regressions before an aggregate score. Explain failures using
saved source and sessions rather than speculating from a summary.

## Pitfalls

The CLI completing successfully does not establish agent quality or complete
coverage. For close comparisons, repeat with separate output directories.
Record what changed, what remained fixed, and the evidence supporting the conclusion.
Call a promising result "best observed" rather than universally better.
