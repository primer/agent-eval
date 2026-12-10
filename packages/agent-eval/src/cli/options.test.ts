import {parseArgs} from 'citty'
import {expect, test} from 'vitest'
import {createScenarioPlan} from '../scenario/plan'
import {
  getConcurrencyValue,
  getScenarioImageRegistry,
  runnerFilterOption,
  runnerOption,
  scenarioImageCacheSizeOption,
  scenarioImageRegistryOption,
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

test('parses an optional scenario image registry', () => {
  const options = {
    'scenario-image-registry': scenarioImageRegistryOption,
  }

  const parsed = parseArgs<typeof options>(['--scenario-image-registry', 'ghcr.io/owner/repo'], options)

  expect(getScenarioImageRegistry(parsed['scenario-image-registry'])).toEqual({
    host: 'ghcr.io',
    repository: 'ghcr.io/owner/repo',
  })
  expect(getScenarioImageRegistry(parseArgs<typeof options>([], options)['scenario-image-registry'])).toBeUndefined()
  expect(() => getScenarioImageRegistry('owner/repo')).toThrow('Invalid scenario image registry "owner/repo"')
})
