#!/usr/bin/env node

import {spawn} from 'node:child_process'
import {readFile, readdir, realpath, stat} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {FlowController} from 'concurrently'
import {DEFAULT_DOCKER_IMAGE} from '../packages/agent-eval/src/sandbox/constants.ts'
import {
  SANDBOX_SYSTEM_LABEL,
  SANDBOX_SYSTEM_SETUP,
  SANDBOX_SYSTEM_VERSION,
} from '../packages/agent-eval/src/sandbox/images/runtime.ts'
import type {Scenario} from '../packages/agent-eval/src/scenario/scenario'

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
const tokenVariables = ['CFS_TOKEN_FILE', 'CFS_FEED_TOKEN_FILE', 'AZURE_FEDERATED_TOKEN_FILE']
const workerArgument = '--scenario-image-worker'
const fixturesOnlyArgument = '--fixtures-only'
const runtimeImage = `agent-eval/scenario-runtime:${DEFAULT_DOCKER_IMAGE.replaceAll(':', '-')}-${SANDBOX_SYSTEM_VERSION.slice(0, 16)}`
const packageSources = ['public', 'cfs'] as const
type PackageSource = (typeof packageSources)[number]

function parsePackageSource(value: string | undefined): PackageSource {
  const source = value || 'public'
  const packageSource = packageSources.find(candidate => {
    return candidate === source
  })
  if (!packageSource) {
    throw new Error(`Expected AGENT_EVAL_PACKAGE_SOURCE to be public or cfs, received ${source}`)
  }
  return packageSource
}

function isWithin(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

async function checkTokenPaths(): Promise<void> {
  if (
    !tokenVariables.some(name => {
      return process.env[name]
    })
  ) {
    return
  }

  let resolvedContext
  try {
    resolvedContext = await realpath(repositoryRoot)
  } catch {
    throw new Error('Unable to safely resolve the Docker build context')
  }

  for (const name of tokenVariables) {
    const token = process.env[name]
    if (!token) {
      continue
    }

    const tokenPath = path.resolve(repositoryRoot, token)
    if (isWithin(repositoryRoot, tokenPath) || isWithin(resolvedContext, tokenPath)) {
      throw new Error(`${name} must be outside the Docker build context`)
    }

    let resolvedToken
    try {
      resolvedToken = await realpath(tokenPath)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT' && name !== 'CFS_TOKEN_FILE') {
        continue
      }
      // The cause includes the token path, which must stay out of build logs
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`Unable to safely resolve ${name}`)
    }
    if (isWithin(resolvedContext, resolvedToken)) {
      throw new Error(`${name} must be outside the Docker build context`)
    }
  }
}

async function usesLocalImage(name: string): Promise<boolean> {
  const dockerfile = await stat(path.join(repositoryRoot, 'scenarios', name, 'Dockerfile')).catch(() => {
    return undefined
  })
  if (!dockerfile?.isFile()) {
    return false
  }
  const config = await readFile(path.join(repositoryRoot, 'scenarios', name, 'scenario.config.ts'), 'utf8').catch(
    () => {
      return ''
    },
  )
  return config.includes(`image: 'agent-eval/scenarios/${name}:local'`)
}

async function selectLocalFixtures(scenarios: ReadonlyArray<Pick<Scenario, 'directory' | 'image'>>): Promise<string[]> {
  const scenariosDirectory = path.join(repositoryRoot, 'scenarios')
  const names = new Set<string>()
  for (const {directory, image} of scenarios) {
    const name = path.basename(directory)
    if (
      path.dirname(directory) === scenariosDirectory &&
      image.type === 'Reference' &&
      image.name === `agent-eval/scenarios/${name}:local` &&
      !names.has(name) &&
      (await usesLocalImage(name))
    ) {
      names.add(name)
    }
  }
  return [...names]
}

async function scenarioDirectories(names: ReadonlyArray<string>): Promise<Array<string>> {
  if (names.length === 0) {
    const entries = (await readdir(path.join(repositoryRoot, 'scenarios'))).sort()
    const directories: Array<string> = []
    for (const name of entries) {
      if (/^[0-9]/.test(name) && (await usesLocalImage(name))) {
        directories.push(`scenarios/${name}`)
      }
    }
    return directories
  }

  const directories = new Set<string>()
  for (const name of names) {
    if (!/^[0-9]+-[A-Za-z0-9-]+$/.test(name)) {
      throw new Error(`Expected a scenario directory name: ${name}`)
    }
    if (!(await usesLocalImage(name))) {
      throw new Error(`Scenario does not use a local image built from its Dockerfile: scenarios/${name}`)
    }
    directories.add(`scenarios/${name}`)
  }
  return Array.from(directories)
}

async function runCommand(command: string, args: ReadonlyArray<string>, input?: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    })
    child.on('error', reject)
    if (child.stdin) {
      child.stdin.on('error', reject)
      child.stdin.end(input)
    }
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`${command} failed with ${signal ? `signal ${signal}` : `exit code ${code}`}`))
    })
  })
}

async function buildScenario(directory: string, packageSource: PackageSource, fixturesOnly: boolean): Promise<void> {
  const name = path.basename(directory)
  const args = [
    'build',
    '--file',
    `${directory}/Dockerfile`,
    '--build-arg',
    `SANDBOX_IMAGE=${runtimeImage}`,
    '--build-arg',
    `PACKAGE_SOURCE=${packageSource}`,
    '--tag',
    `agent-eval/scenarios/${name}:local`,
    '.',
  ]
  console.log(`Building ${name}`)

  if (packageSource === 'public') {
    await runCommand('docker', args)
  } else if (process.env.CFS_TOKEN_FILE) {
    await runCommand('docker', [...args, '--secret', `id=cfs_feed_token,src=${process.env.CFS_TOKEN_FILE}`])
  } else {
    await runCommand('gh', ['cfs', '--', 'docker', ...args])
  }
  if (!fixturesOnly) {
    await runCommand('node', [
      'packages/agent-eval/bin/agent-eval',
      'scenario',
      'image',
      'build',
      name,
      `--scenarios=${path.dirname(directory)}`,
    ])
  }
  console.log(`Built ${name}`)
}

async function buildScenarioImages(names: ReadonlyArray<string>, {fixturesOnly = false} = {}): Promise<void> {
  parsePackageSource(process.env.AGENT_EVAL_PACKAGE_SOURCE)
  const value = process.env.SCENARIO_BUILD_CONCURRENCY || '4'
  const concurrency = Number(value)
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(concurrency)) {
    throw new Error('SCENARIO_BUILD_CONCURRENCY must be a positive integer')
  }

  if (fixturesOnly && names.length === 0) {
    return
  }
  const directories = await scenarioDirectories(names)
  await checkTokenPaths()
  if (directories.length === 0) {
    return
  }

  await runCommand(
    'docker',
    ['build', '--tag', runtimeImage, '-'],
    `FROM ${DEFAULT_DOCKER_IMAGE}\n${SANDBOX_SYSTEM_SETUP}\nLABEL ${SANDBOX_SYSTEM_LABEL}=${SANDBOX_SYSTEM_VERSION}\n`,
  )

  const {createConcurrently, KillOthers, Logger, LogError, LogOutput} = await import('concurrently')
  const abortController = new AbortController()
  const stopOnFailure: FlowController = {
    handle(commands) {
      for (const command of commands) {
        command.close.subscribe(({exitCode}) => {
          if (exitCode !== 0 && !abortController.signal.aborted) {
            abortController.abort()
            console.error(`Failed ${command.name} (exit code ${exitCode})`)
          }
        })
      }
      return {
        commands,
      }
    },
  }

  const logger = new Logger({
    prefixFormat: 'name',
  })
  const {result} = createConcurrently(
    directories.map((directory, index) => {
      return {
        command: String(index),
        name: path.basename(directory),
      }
    }),
    {
      maxProcesses: Math.min(concurrency, directories.length),
      cwd: repositoryRoot,
      abortSignal: abortController.signal,
      logger,
      prefixColors: ['auto'],
      outputStream: process.stdout,
      spawn: (command, options) => {
        return spawn(
          process.execPath,
          [
            fileURLToPath(import.meta.url),
            workerArgument,
            directories[Number(command)],
            ...(fixturesOnly ? [fixturesOnlyArgument] : []),
          ],
          options,
        )
      },
      controllers: [
        new LogError({logger}),
        new LogOutput({logger}),
        stopOnFailure,
        new KillOthers({
          logger,
          abortController,
          conditions: ['failure'],
          killSignal: undefined,
        }),
      ],
    },
  )

  await result.catch(error => {
    throw new Error('Scenario image builds failed', {cause: error})
  })
}

async function main(args: string[]): Promise<void> {
  if (args[0] === workerArgument) {
    const [, directory, mode, ...rest] = args
    if (
      !directory ||
      (mode !== undefined && mode !== fixturesOnlyArgument) ||
      rest.length !== 0 ||
      !/^[0-9]/.test(path.basename(directory)) ||
      directory !== `scenarios/${path.basename(directory)}`
    ) {
      throw new Error('Invalid scenario image worker arguments')
    }
    const packageSource = parsePackageSource(process.env.AGENT_EVAL_PACKAGE_SOURCE)
    await checkTokenPaths()
    await buildScenario(directory, packageSource, mode === fixturesOnlyArgument)
    return
  }

  const fixturesOnly = args[0] === fixturesOnlyArgument
  await buildScenarioImages(fixturesOnly ? args.slice(1) : args, {fixturesOnly})
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

export {buildScenarioImages, selectLocalFixtures}
