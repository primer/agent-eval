import {promises as fs} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {expect, test} from 'vitest'
import type {Scenario} from '../scenario/scenario'
import {CopilotLocalSandbox} from './copilot-local'

test('copies scenario files, preserves command environment, rejects escaping paths, and cleans up', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-eval-copilot-local-test-'))
  const previousPath = process.env.PATH
  const rootfs = path.join(directory, 'rootfs')
  const scenarioDirectory = path.join(directory, 'scenario')
  const binDirectory = path.join(directory, 'bin')
  const fakeBwrap = path.join(binDirectory, 'bwrap')
  const bwrapArguments = path.join(directory, 'bwrap-arguments.txt')
  const requiredFiles = [
    ['usr/local/bin/node', 0o755],
    ['opt/agent-eval/copilot/bin/copilot', 0o755],
    ['opt/agent-eval/sdk-runner/run.cjs', 0o644],
  ] as const

  try {
    await Promise.all([
      fs.mkdir(scenarioDirectory, {recursive: true}),
      fs.mkdir(binDirectory, {recursive: true}),
      ...requiredFiles.map(async ([file, mode]) => {
        const filepath = path.join(rootfs, file)
        await fs.mkdir(path.dirname(filepath), {recursive: true})
        await fs.writeFile(filepath, '')
        await fs.chmod(filepath, mode)
      }),
    ])
    await fs.writeFile(path.join(scenarioDirectory, 'fixture.txt'), 'fixture')
    await fs.writeFile(
      fakeBwrap,
      `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s\\n' "$@" > ${JSON.stringify(bwrapArguments)}
tmpdir=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bind)
      [ "$3" = "/tmp" ] && tmpdir=$2
      shift 3
      ;;
    --setenv)
      value=$3
      if [ "$2" = "AGENT_EVAL_COMMAND_ENV_FILE" ]; then
        value="$tmpdir/\${value#/tmp/}"
      fi
      export "$2=$value"
      shift 3
      ;;
    --)
      shift
      exec "$@"
      ;;
    *)
      shift
      ;;
  esac
done
`,
    )
    await fs.chmod(fakeBwrap, 0o755)
    process.env.PATH = `${binDirectory}${path.delimiter}${previousPath ?? ''}`

    const sandbox = await CopilotLocalSandbox.create({
      rootfs,
      scenario: {
        directory: scenarioDirectory,
        image: {type: 'Default'},
        checks: [],
        judges: [],
      } as unknown as Scenario,
    })
    try {
      expect(await sandbox.readFile('fixture.txt')).toBe('fixture')
      expect(await sandbox.readdir('/home/node/.agents')).toEqual(['skills'])
      await sandbox.writeFile('result.txt', 'result')
      expect(await sandbox.readFile('result.txt')).toBe('result')
      await expect(sandbox.writeFile('../outside.txt', 'blocked')).rejects.toThrow('outside the copilot-local sandbox')
      await expect(
        sandbox.runCommand('node', ['-e', 'console.log(process.env.COPILOT_GITHUB_TOKEN)'], {
          env: {COPILOT_GITHUB_TOKEN: 'test-token'},
        }),
      ).resolves.toMatchObject({stdout: 'test-token\n', exitCode: 0})
      expect(await fs.readFile(bwrapArguments, 'utf8')).not.toContain('test-token')
    } finally {
      await sandbox[Symbol.asyncDispose]()
    }

    await expect(sandbox.readFile('result.txt')).rejects.toMatchObject({code: 'ENOENT'})
  } finally {
    if (previousPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = previousPath
    }
    await fs.rm(directory, {recursive: true, force: true})
  }
})
