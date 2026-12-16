# Set `AGENT_EVAL_LOG_FORMAT=json` to keep JSON logs in CI

Starting in 0.25.0, `agent-eval` writes human-readable logs in every
environment, including CI. Earlier versions wrote newline-delimited JSON when
`CI` or `GITHUB_ACTIONS` was set. If your workflow parses these logs, set
`AGENT_EVAL_LOG_FORMAT=json`.

Before (`0.24.x`):

```yaml
- run: npx agent-eval experiment run my-experiment
```

After (`0.25.0`):

```yaml
- run: npx agent-eval experiment run my-experiment
  env:
    AGENT_EVAL_LOG_FORMAT: json
```

## Verification

- Run the workflow. Each log line should be a JSON object.
- Without `AGENT_EVAL_LOG_FORMAT`, log lines should be human-readable.
