import {parseArgs} from 'citty'
import {expect, test} from 'vitest'
import {createScenarioPlan} from '../scenario/plan'
import {
  getConcurrencyValue,
  getContainerResources,
  runnerFilterOption,
  runnerOption,
  scenarioImageCacheSizeOption,
} from './options'

test.each([
  {
    args: [],
    expected: 'copilot-cli',
  },
  {
    args: ['--runner', 'copilot-sdk'],
    expected: 'copilot-sdk',
  },
] as const)('passes the CLI runner to scenario trials: $expected', ({args, expected}) => {
  const options = {
    runner: runnerOption,
  }
  const parsed = parseArgs<typeof options>([...args], options)

  const plan = createScenarioPlan({
    scenario: {
      id: 'example',
      directory: '/scenarios/example',
      prompt: 'Create a page',
      tags: [],
      checks: [],
      judges: [],
      image: {
        type: 'Default',
      },
    },
    runner: parsed.runner,
  })

  expect(plan.trials[0].runner).toBe(expected)
})

test('leaves saved-plan runner filtering unset by default', () => {
  const options = {
    runner: runnerFilterOption,
  }
  const parsed = parseArgs<typeof options>([], options)

  expect(parsed.runner).toBeUndefined()
})

test('parses a scenario image cache size and requires a positive integer', () => {
  const options = {
    'scenario-image-cache-size': scenarioImageCacheSizeOption,
  }

  const parsed = parseArgs<typeof options>(['--scenario-image-cache-size', '8'], options)

  expect(getConcurrencyValue(parsed['scenario-image-cache-size']!, 'scenario-image-cache-size')).toBe(8)
  expect(() => getConcurrencyValue('0', 'scenario-image-cache-size')).toThrow(
    'Expected --scenario-image-cache-size to be a positive integer, received: "0"',
  )
})

test('leaves container resources unlimited when no limits are set', () => {
  expect(getContainerResources({})).toEqual({})
})

test.each([
  {memory: '512m', cpus: '2', expected: {memoryBytes: 512 * 1024 ** 2, cpus: 2}},
  {memory: '1.5G', cpus: '0.5', expected: {memoryBytes: 1.5 * 1024 ** 3, cpus: 0.5}},
  {memory: '6291456', cpus: '0.01', expected: {memoryBytes: 6 * 1024 ** 2, cpus: 0.01}},
])(
  'parses container resource limits: --container-memory $memory --container-cpus $cpus',
  ({memory, cpus, expected}) => {
    expect(getContainerResources({'container-memory': memory, 'container-cpus': cpus})).toEqual(expected)
  },
)

test.each(['0', '5m', '-1g', '4gb', 'large', ''])('rejects container memory %j', memory => {
  expect(() => getContainerResources({'container-memory': memory})).toThrow(
    `Expected --container-memory to be a size of at least 6m, such as 512m or 4g, received: ${JSON.stringify(memory)}`,
  )
})

test.each(['0', '0.001', '-1', 'two', '', '10000000'])('rejects container CPUs %j', cpus => {
  expect(() => getContainerResources({'container-cpus': cpus})).toThrow(
    `Expected --container-cpus to be a number from 0.01 to 9007199, received: ${JSON.stringify(cpus)}`,
  )
})
