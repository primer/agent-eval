# Models and runners

**Use when:** selecting models, effort, or implementation backends. A model
variant is one model/effort pair; a runner is a separate dimension.

## Contract

| Location                            | Shape or default                                         |
| :---------------------------------- | :------------------------------------------------------- |
| Benchmark/experiment `models`       | Model strings or `{name, reasoningEfforts?}` objects     |
| Omitted or empty `reasoningEfforts` | One variant with `medium` effort (`standard` for Fusion) |
| Model string                        | One variant with `medium` effort (`standard` for Fusion) |
| Judge `model`                       | `{name, reasoningEffort}` (singular)                     |
| Benchmark/experiment `runners`      | `copilot-cli`, `copilot-sdk`, or both                    |
| Default implementation runner       | `copilot-cli`                                            |
| Standalone `scenario run` model     | Currently `gpt-5.6-luna`, `low`                          |

Model names and allowed efforts must be supported by the installed package
**and** authorized for the token. Check configuration types or
[upstream model definitions](https://github.com/primer/agent-eval/blob/main/packages/agent-eval/src/model.ts);
do not assume arbitrary Copilot model names are accepted.

Claude Fable 5.2 uses `claude-fable-5.2` and supports `low`, `medium`, `high`,
`xhigh`, and `max` reasoning efforts.

GPT-6.3 Astra uses `gpt-6.3-astra` and supports `low`, `medium`, `high`,
`xhigh`, and `max` reasoning efforts.

Use `fusion` for [Copilot Fusion](https://docs.github.com/en/copilot/concepts/models/copilot-fusion),
which selects models dynamically. Its `reasoningEfforts` are Fusion tiers:
`standard`, `high`, and `max`. The default is `standard`; a judge's singular
`reasoningEffort` accepts the same tiers.

There is no `--model` flag. Use an experiment with one model variant when model
selection matters. Judge and walkthrough sessions use the CLI even when
implementation uses the SDK. Walkthrough capture uses the trial's model and
reasoning effort (or Fusion tier), so it does not require access to a separate
model.

## Configuration fragments

Insert this property into a benchmark or experiment configuration:

```ts
models: ['gpt-5.4', {name: 'gpt-5.4', reasoningEfforts: ['low', 'high']}]
```

This expands to three variants: `medium` from the string, then `low` and `high`.
For a quick run, use only one explicit effort.

For Fusion, this expands to `standard`, `high`, and `max`:

```ts
models: ['fusion', {name: 'fusion', reasoningEfforts: ['high', 'max']}]
```

Inside a judge definition, use a resolved variant instead:

```ts
model: {name: 'gpt-5.4', reasoningEffort: 'low'}
```

Note singular `reasoningEffort` for a judge versus plural `reasoningEfforts`
in benchmark/experiment model configuration. A judge does not accept a bare
model string.

## Run

For a new benchmark or experiment run or plan, set `runners` in the
configuration:

```ts
runners: ['copilot-sdk']
```

For `plan run`, `--runner` **filters existing trials**; it does not rewrite
their runner or create missing combinations. Shard assignment happens before
this filter. Omitting the filter runs all runners in the plan. Standalone
`scenario run` defaults `--runner` to `copilot-cli`.

These are command templates; substitute your configuration or scenario ID:

```sh
npx agent-eval benchmark run baseline
npx agent-eval experiment plan create comparison --output-path sdk-plan.json
npx agent-eval experiment plan run --plan-path sdk-plan.json --runner copilot-sdk
npx agent-eval scenario run example --runner copilot-sdk
```

## Verify

Inspect plan trials for the exact model names, efforts, and runners intended.
After execution, confirm those dimensions in trial results before comparing
conditions. Verify that runner filtering selected trials rather than assuming
it created new combinations.

## Pitfalls

`runners: ['copilot-cli', 'copilot-sdk']` multiplies a benchmark's or experiment's
trial count.
Keep runner groups separate when interpreting results. Older plans without a
runner default to the CLI when parsed, as do older trial output files. Parsed
trials and outputs always have a runner; consumers constructing trial outputs
directly must include `runner`. Create a new plan to add a runner missing from
an existing plan.
