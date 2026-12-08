# Sandbox

**Use when:** installing trial resources, running commands, or moving files
between the host and a trial's Docker workspace.

## Contract

| Item                      | Rule                                              |
| :------------------------ | :------------------------------------------------ |
| Access                    | Use the `sandbox` supplied to setup/check hooks   |
| Lifecycle                 | The harness creates and disposes trial containers |
| Default user              | `node`                                            |
| Command working directory | `/home/sandbox/workspace`                         |
| Command result            | `{stdout, stderr, exitCode}`                      |
| Nonzero exit              | Rejects unless `allowNonZeroExitCode: true`       |

The container isolates the task from the host workspace. This is not a reason
to expose secrets or run untrusted fixtures without review: setup hooks run
from host-loaded configuration, package installs execute code, and the agent
has broad command permissions inside the container.

The default runtime provides Node.js, npm, mise, Git, Chromium, and Copilot tooling.
Scenarios share one sandbox base per Node image. A custom scenario image must
build from `AGENT_EVAL_BASE_IMAGE` or be a Debian-based Node image with npm,
`apt-get`, and a `node` user; the harness layers its tools on top of the latter.
The `copilot-sdk` runner uses the image's `node`, which must be Node.js
`^20.19.0 || >=22.12.0`. See [Customize the image](scenarios.md#customize-the-image).

## Methods

Use the sandbox supplied to hooks; its runtime implementations are internal.

| Method                | Purpose                                                                      |
| :-------------------- | :--------------------------------------------------------------------------- |
| `copy`                | Copy a host file or directory into the container, optionally excluding paths |
| `download`            | Copy a container file or directory to the host                               |
| `glob`                | Match file and directory paths in the container                              |
| `readdir`             | List entries in a container directory                                        |
| `readFile`            | Read UTF-8 text in the container                                             |
| `writeFile`           | Write UTF-8 text in the container                                            |
| `exists`              | Check whether a container path exists                                        |
| `runCommand`          | Run a command and capture stdout, stderr, and exit code                      |
| `addAgentInstruction` | Append project-level `AGENTS.md` instructions                                |
| `addAgentSkill`       | Install a skill body and optional supporting files                           |
| `addCustomAgent`      | Install a custom agent with optional files and tools                         |
| `addMcpServer`        | Add an MCP server to the container's Copilot configuration                   |
| `addCopilotPlugin`    | Install a local, remote, or marketplace plugin                               |

See [treatments](treatments.md) for resource installation examples. Consult the
installed TypeScript interface for signatures and supported options.

`sandbox.glob(pattern, options)` accepts a string or array of patterns.
Patterns and `cwd` default to the sandbox workspace; absolute paths refer
to the container. Use options such as `ignore`, `nodir`, `dot`, and
`absolute` to control matches. Matching is case-sensitive by default,
and results are not sorted. Options must be serializable: `ignore` accepts a
string or array of patterns, not callbacks. `AbortSignal` is not supported.

## Command fragment

For a fixture that defines an npm `test` script, this fragment can run inside a
setup or check hook. It demonstrates command handling, not a complete check:

```ts
const result = await sandbox.runCommand('npm', ['run', 'test'], {
  allowNonZeroExitCode: true,
})
if (result.exitCode !== 0) {
  throw new Error(`Tests failed: ${result.stderr}`)
}
```

Set `allowNonZeroExitCode` only when you will explicitly interpret
the result, such as parsing assertion failures. Other options include `env`
and `user`. Prefer the default `node` user; request `root` only for necessary
system-level setup.

## Run and verify

Run the enclosing scenario, benchmark, or experiment. Inspect command errors
and saved artifacts to confirm setup produced the intended environment.
Resource-specific verification is covered in [treatments](treatments.md).

## Copilot local sandbox

Experiment and benchmark `run` and `plan run` commands accept
`--sandbox copilot-local`. Docker remains the default. This backend requires a
Linux host with Bubblewrap (`bwrap`) and a prepared root filesystem selected by
`AGENT_EVAL_COPILOT_SANDBOX_ROOT`. The root filesystem must contain executable
files at `/usr/local/bin/node` and `/opt/agent-eval/copilot/bin/copilot`, plus
a readable `/opt/agent-eval/sdk-runner/run.cjs`; use the Copilot CLI version
pinned by the agent-eval tools image (currently `1.0.117`).

The backend currently accepts only `copilot-sdk` trials using the default
scenario image and no setup hooks, checks, or judges. The walkthrough is
recorded as unavailable. The entire selected plan is checked before trials
start; unsupported plans and an unavailable sandbox environment fail closed.
Use `--attempt-concurrency <n>` to limit concurrent local attempts. Docker
continues to use `--container-concurrency`.

This is not equivalent to Docker isolation. Copilot documents its local tool
policy as best-effort, and the local sandbox does not impose host disk quotas or
provide a disposable worker lifecycle. agent-eval does not provision, verify,
or destroy the worker; an external scheduler must provide a dedicated,
disposable Linux worker and retire it after the run. Use reviewed fixtures;
do not treat this backend as protection for a shared host, untrusted scenario
code, network access, or credentials.

For example:

```sh
AGENT_EVAL_COPILOT_SANDBOX_ROOT=/opt/agent-eval/rootfs \
  npx agent-eval experiment run comparison --sandbox copilot-local --attempt-concurrency 2
```

## Pitfalls

Commands use executable/argument arrays, not implicit shell evaluation.
For shell syntax, explicitly invoke `sh` with `['-c', '...']`.
Each command starts in `/home/sandbox/workspace`; a `cd` in one invocation does
not carry into the next.

Host and container paths are different namespaces. `copy` takes a host source
and container destination; `download` reverses that direction. Container file
operations use workspace-relative paths or container absolute paths. A server's
`localhost` inside the container is not the host's `localhost`.

Keep dependencies pinned and setup reproducible. Do not assume credentials or
host-installed tools automatically exist in a trial container.
