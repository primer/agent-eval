import {parseArgs} from 'citty'
import {expect, test} from 'vitest'
import {createScenarioPlan} from '../scenario/plan'
import {
  getConcurrencyValue,
  getRetriesValue,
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

test.each([
  {input: undefined, expected: undefined},
  {input: '0', expected: 0},
  {input: '3', expected: 3},
])('parses retries from the CLI: $input', ({input, expected}) => {
  expect(getRetriesValue(input)).toBe(expected)
})

test.each(['-1', '1.5', 'two', ''])('rejects invalid CLI retries: %j', input => {
  expect(() => getRetriesValue(input)).toThrow('Expected --retries to be a non-negative integer')
})
