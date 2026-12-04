---
name: update-sandbox-tools
description: Keep the sandbox Copilot SDK and its paired GitHub Copilot CLI versions up to date
on:
  schedule: weekly
  workflow_dispatch:
permissions:
  contents: read
  copilot-requests: write
engine: copilot
imports:
  - shared/dependency-updater.md
network:
  allowed:
    - defaults
    - node
tools:
  bash:
    - 'git:diff'
    - 'node script/get-cooled-npm-release.ts @microsoft/copilot-sdk'
    - 'pnpm:*'
  edit:
steps:
  - name: configure pnpm
    run: |
      mkdir -p "$HOME/.npm-global/bin"
      corepack enable --install-directory "$HOME/.npm-global/bin"
      corepack install
      echo "$HOME/.npm-global/bin" >> "$GITHUB_PATH"
safe-outputs:
  create-pull-request:
    title-prefix: 'chore: '
    labels:
      - dependencies
    draft: true
    fallback-as-issue: false
    if-no-changes: ignore
    protected-files: allowed
    allowed-files:
      - packages/agent-eval/package.json
      - packages/agent-eval/src/sandbox/images/tools.ts
      - pnpm-lock.yaml
      - .changeset/*.md
  noop:
timeout-minutes: 30
---

# Update sandbox tools

Keep the stable version of the Copilot SDK used by evaluation sandboxes up to date, together with the GitHub Copilot CLI version it is paired with.

npm is supplied by the base Node.js image and has no separate version pin. Do not add an npm pin or update the base image in this workflow.

## Version sources and pins

| Tool               | Eligible stable version                                         | Current pin                                                                         |
| ------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Copilot SDK        | `node script/get-cooled-npm-release.ts @microsoft/copilot-sdk`  | `@microsoft/copilot-sdk` in `devDependencies` of `packages/agent-eval/package.json` |
| GitHub Copilot CLI | `copilotCliVersion` in the installed Copilot SDK `package.json` | `COPILOT_CLI_VERSION` in `packages/agent-eval/src/sandbox/images/tools.ts`          |

The sandbox runner bundles the Copilot SDK and starts the installed GitHub Copilot CLI, so both versions must stay paired. Never update the CLI independently of the SDK.

## Required process

1. Read both current pins before making changes.
2. Run the Copilot SDK command in the table. It returns the stable npm `latest` version only after seven full days have elapsed since publication. Do not use any other versions or install unverified releases. If the lookup fails, report the failure without updating the pins.
3. If the Copilot SDK has no eligible version newer than its pin, call `noop` and report why.
4. Run `pnpm --filter @primer/agent-eval add --save-dev --save-exact @microsoft/copilot-sdk@<version>` with the eligible version.
5. Read `copilotCliVersion` from `packages/agent-eval/node_modules/@microsoft/copilot-sdk/package.json` and set `COPILOT_CLI_VERSION` to that value.
6. Run `pnpm install --frozen-lockfile`.
7. Run the repository CI commands:
   - `pnpm run build`
   - `pnpm run format:diff`
   - `pnpm exec turbo run lint`
   - `pnpm exec turbo run lint:npm`
   - `pnpm test --run`
   - `pnpm exec turbo run type-check`
8. Inspect `git diff` and confirm that only the allowed files changed and that `pnpm-lock.yaml` only changes entries for `@microsoft/copilot-sdk` and its dependencies. Do not make unrelated dependency updates.
9. Create one draft pull request as the final action. Use the title `update sandbox tool versions`. In the body:
   - List the Copilot SDK and GitHub Copilot CLI with their old and new versions.
   - Include the validation commands and their results.

Run each required command once. Continue through the remaining validation commands if one fails, and report the failure in the pull request. Do not use subagents, retry denied commands, investigate unrelated failures, modify files to establish a baseline, or create temporary files in the repository.

Never edit generated agentic workflow lockfiles or any other files under `.github/workflows`.
