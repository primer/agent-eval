#!/usr/bin/env node

import {spawn} from 'node:child_process'
import {readFile, readdir, realpath, stat} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createConcurrently, KillOthers, Logger, LogError, LogOutput} from 'concurrently'
import type {FlowController} from 'concurrently'

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
const tokenVariables = ['CFS_TOKEN_FILE', 'CFS_FEED_TOKEN_FILE', 'AZURE_FEDERATED_TOKEN_FILE']
const workerArgument = '--scenario-image-worker'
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

async function runCommand(command: string, args: ReadonlyArray<string>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`${command} failed with ${signal ? `signal ${signal}` : `exit code ${code}`}`))
    })
  })
}

async function buildScenario(directory: string, packageSource: PackageSource): Promise<void> {
  const name = path.basename(directory)
  const args = [
    'build',
    '--file',
    `${directory}/Dockerfile`,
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
  await runCommand('node', [
    'packages/agent-eval/bin/agent-eval',
    'scenario',
    'image',
    'build',
    name,
    `--scenarios=${path.dirname(directory)}`,
  ])
  console.log(`Built ${name}`)
}

async function main(): Promise<void> {
  if (process.argv[2] === workerArgument) {
    const directory = process.argv[3]
    if (
      !directory ||
      process.argv.length !== 4 ||
      !/^[0-9]/.test(path.basename(directory)) ||
      directory !== `scenarios/${path.basename(directory)}`
    ) {
      throw new Error('Invalid scenario image worker directory')
    }
    const packageSource = parsePackageSource(process.env.AGENT_EVAL_PACKAGE_SOURCE)
    await checkTokenPaths()
    await buildScenario(directory, packageSource)
    return
  }

  parsePackageSource(process.env.AGENT_EVAL_PACKAGE_SOURCE)
  const value = process.env.SCENARIO_BUILD_CONCURRENCY || '4'
  const concurrency = Number(value)
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(concurrency)) {
    throw new Error('SCENARIO_BUILD_CONCURRENCY must be a positive integer')
  }

  const directories = await scenarioDirectories(process.argv.slice(2))
  await checkTokenPaths()
  if (directories.length === 0) {
    return
  }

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
          [fileURLToPath(import.meta.url), workerArgument, directories[Number(command)]],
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

  try {
    await result
  } catch {
    process.exitCode = 1
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
