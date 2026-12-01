# Agent sandbox and permissions

**Use when:** restricting what the implementation agent may access during a
trial. Use this to put the agent in Copilot's sandbox, limit filesystem or
network access, or approve and deny specific tools.

## Contract

| Item        | Rule                                                                                      |
| :---------- | :---------------------------------------------------------------------------------------- |
| Field       | `agent` on benchmarks, experiments, and scenarios                                         |
| Shape       | `{sandbox?, permissions?}`                                                                |
| Precedence  | Benchmark, then experiment, then scenario; later booleans win and rule lists are combined |
| Default     | Sandbox disabled; all tools, paths, and URLs allowed                                      |
| Scope       | Only the implementation agent; setup, checks, judges, and capture run without these rules |
| `sandbox`   | `true`, `false`, or a policy object; a policy object enables the sandbox                  |
| SDK runner  | Supports `sandbox`; rejects `permissions` other than the defaults                         |
| Unset field | Uses Copilot's own sandbox default                                                        |

## Example

```ts
import {defineConfig} from '@primer/agent-eval/experiment'

export default defineConfig({
  name: 'Sandboxed agent',
  description: 'Run the agent without network access',
  models: ['gpt-5.5'],
  scenarios: ['example'],
  treatments: [],
  agent: {
    sandbox: {
      filesystem: {deniedPaths: ['/home/node/.ssh']},
      network: {allowOutbound: false, allowedHosts: ['registry.npmjs.org']},
    },
    permissions: {denyTools: ['shell(git push)']},
  },
})
```

A scenario can override the global setting, for example with
`agent: {sandbox: false}` when the task needs unrestricted access.

## Sandbox

These fields mirror Copilot CLI's `sandbox` settings. Run `copilot help sandbox`
for details about each field.

| Field                        | Meaning                                                    |
| :--------------------------- | :--------------------------------------------------------- |
| `enabled`                    | Turns the sandbox on or off                                |
| `filesystem.readwritePaths`  | Extra paths the agent may read and write                   |
| `filesystem.readonlyPaths`   | Extra paths the agent may only read                        |
| `filesystem.deniedPaths`     | Paths the agent may not access                             |
| `network.allowOutbound`      | Allows outbound network access                             |
| `network.allowLocalNetwork`  | Allows access to local network addresses                   |
| `network.allowedHosts`       | Hosts the agent may reach                                  |
| `network.blockedHosts`       | Hosts the agent may not reach                              |
| `addCurrentWorkingDirectory` | Grants read/write access to the working directory          |
| `allowDevToolAccess`         | Grants access to common developer tool caches and settings |

Copilot's defaults allow network access and the working directory.

Running Copilot's sandbox inside the trial container requires the container
to create Linux namespaces. When the sandbox is enabled, agent-eval:

- Adds bubblewrap, slirp4netns, iptables, and iproute2 to the scenario image
  with `apt-get`, so the image must be Debian-based.
- Starts the container with unconfined seccomp and AppArmor profiles and
  creates `/dev/net/tun`.

Those container settings weaken Docker's isolation of the trial from the host.
Use the agent sandbox only on hosts where that is acceptable.

## Permissions

These fields map to Copilot CLI permission flags. Run `copilot help permissions`
for the rule syntax.

| Field           | CLI flag            | Default |
| :-------------- | :------------------ | :------ |
| `allowAllTools` | `--allow-all-tools` | `true`  |
| `allowAllPaths` | `--allow-all-paths` | `true`  |
| `allowAllUrls`  | `--allow-all-urls`  | `true`  |
| `allowTools`    | `--allow-tool`      | `[]`    |
| `denyTools`     | `--deny-tool`       | `[]`    |
| `allowUrls`     | `--allow-url`       | `[]`    |
| `denyUrls`      | `--deny-url`        | `[]`    |
| `allowPaths`    | `--add-dir`         | `[]`    |

Deny rules take precedence over allow rules. Trials run in autopilot mode, so
any request that is not approved is denied.

## Verify

1. Run `npx agent-eval experiment plan create <id> --output-path ./plan.json`
   and confirm that each trial's `agent` field has the expected policy.
2. Run one trial and inspect the agent's tool calls in the trial results for
   denied commands or blocked network requests.

## Pitfalls

- Denying a tool the task depends on measures that restriction rather than the
  agent's ability.
- Restricting `allowAllUrls` or the network also affects package installs the
  agent performs.
- Comparing runs with and without the sandbox in one experiment requires
  separate experiments, because `agent` is not a treatment field.
