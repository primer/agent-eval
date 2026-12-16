import path from 'node:path'
import {CopilotRunnerSchema} from '../copilot-runner'
import type {ContainerResources} from '../sandbox/types'
import type {Shard} from '../shard'

const benchmarksOption = {
  type: 'string',
  description: 'The directory containing local benchmark files',
  default: './benchmarks',
} as const

const copilotConcurrencyOption = {
  type: 'string',
  alias: 'c',
  description: 'The maximum number of Copilot sessions to run in parallel',
  default: '1',
} as const

const containerConcurrencyOption = {
  type: 'string',
  description: 'The maximum number of trial containers to run in parallel',
  default: '5',
} as const

const scenarioImageCacheSizeOption = {
  type: 'string',
  description:
    'The maximum number of scenario Docker images to keep cached (defaults to container concurrency plus one)',
} as const

const containerMemoryOption = {
  type: 'string',
  description: 'The maximum memory for each trial container, such as 512m or 4g (defaults to no limit)',
} as const

const containerCpusOption = {
  type: 'string',
  description: 'The maximum number of CPUs for each trial container, such as 1.5 (defaults to no limit)',
} as const

const MEMORY_UNITS = {
  b: 1,
  k: 1024,
  m: 1024 ** 2,
  g: 1024 ** 3,
} as const

// Docker rejects memory limits below 6 MiB and CPU limits below 0.01
const MIN_CONTAINER_MEMORY_BYTES = 6 * MEMORY_UNITS.m
const MIN_CONTAINER_CPUS = 0.01
// Docker receives CPU limits as an integer number of nanoCPUs
const MAX_CONTAINER_CPUS = Math.floor(Number.MAX_SAFE_INTEGER / 1e9)

function getContainerMemoryValue(input: string): number {
  const match = /^(\d+(?:\.\d+)?)([bkmg])?$/i.exec(input.trim())
  const unit = (match?.[2]?.toLowerCase() ?? 'b') as keyof typeof MEMORY_UNITS
  const bytes = match ? Math.floor(Number(match[1]) * MEMORY_UNITS[unit]) : Number.NaN
  if (!Number.isSafeInteger(bytes) || bytes < MIN_CONTAINER_MEMORY_BYTES) {
    throw new Error(
      `Expected --container-memory to be a size of at least 6m, such as 512m or 4g, received: ${JSON.stringify(input)}`,
    )
  }

  return bytes
}

function getContainerCpusValue(input: string): number {
  const value = Number(input)
  if (!/^\d+(?:\.\d+)?$/.test(input.trim()) || !(value >= MIN_CONTAINER_CPUS && value <= MAX_CONTAINER_CPUS)) {
    throw new Error(
      `Expected --container-cpus to be a number from ${MIN_CONTAINER_CPUS} to ${MAX_CONTAINER_CPUS}, received: ${JSON.stringify(input)}`,
    )
  }

  return value
}

type ContainerResourceArgs = {
  'container-memory'?: string
  'container-cpus'?: string
}

/**
 * Parses the container resource limit options. An omitted option leaves that
 * resource unlimited.
 */
function getContainerResources(args: ContainerResourceArgs): ContainerResources {
  return {
    ...(args['container-memory'] === undefined
      ? {}
      : {
          memoryBytes: getContainerMemoryValue(args['container-memory']),
        }),
    ...(args['container-cpus'] === undefined
      ? {}
      : {
          cpus: getContainerCpusValue(args['container-cpus']),
        }),
  }
}

function getConcurrencyValue(input: string, option: string): number {
  const value = Number(input)
  if (!/^\d+$/.test(input.trim()) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Expected --${option} to be a positive integer, received: ${JSON.stringify(input)}`)
  }

  return value
}

const experimentsOption = {
  type: 'string',
  description: 'The directory containing local experiment files',
  default: './experiments',
} as const

const githubCopilotTokenOption = {
  type: 'string',
  description: 'The GitHub Copilot token to use for authentication',
} as const

const COPILOT_GITHUB_TOKEN = process.env.COPILOT_GITHUB_TOKEN

function getCopilotToken(value?: string): string {
  if (value) {
    return value
  }

  if (COPILOT_GITHUB_TOKEN) {
    return COPILOT_GITHUB_TOKEN
  }

  throw new Error(
    'Expected a GitHub Copilot token to be provided via the --token option or the COPILOT_GITHUB_TOKEN environment variable',
  )
}

const outputDirectoryOption = {
  type: 'string',
  description: 'The directory containing output.json and its artifacts',
  default: './results',
} as const

const DEFAULT_OUTPUT_FILE = 'output.json'

function getOutputPath(outputDirectory: string, shard?: Shard): string {
  if (shard) {
    return path.join(outputDirectory, `output-${shard.order}.json`)
  }
  return path.join(outputDirectory, DEFAULT_OUTPUT_FILE)
}

const planOption = {
  type: 'string',
  description: 'The path to a plan for a benchmark or experiment run',
} as const

const scenariosOption = {
  type: 'string',
  description: 'The directory containing scenario directories',
  default: './scenarios',
} as const

const runnerOption = {
  type: 'enum',
  options: CopilotRunnerSchema.options,
  description: 'The implementation runner to use',
  default: 'copilot-cli',
} as const

const runnerFilterOption = {
  type: 'enum',
  options: CopilotRunnerSchema.options,
  description: 'Select saved-plan trials with this runner (defaults to all configured runners)',
} as const

const shardOption = {
  type: 'string',
  description: 'The durable plan shard to run, formatted as order/total',
} as const

export {
  benchmarksOption,
  copilotConcurrencyOption,
  containerConcurrencyOption,
  scenarioImageCacheSizeOption,
  containerMemoryOption,
  containerCpusOption,
  getContainerResources,
  getConcurrencyValue,
  githubCopilotTokenOption,
  getCopilotToken,
  experimentsOption,
  outputDirectoryOption,
  getOutputPath,
  planOption,
  scenariosOption,
  runnerOption,
  runnerFilterOption,
  shardOption,
}
