import {expectTypeOf, test} from 'vitest'
import {defineConfig as benchmark} from '../benchmark.js'
import {defineConfig as experiment} from '../experiment.js'
import {defineConfig as scenario} from '../scenario.js'
import type {Runner} from '../index.js'

test('config entrypoints expose parsed defaults and reject unsupported shapes', () => {
  const baseline = benchmark({name: 'baseline', description: '', models: [], capabilities: []})
  const comparison = experiment({
    name: 'comparison',
    description: '',
    models: [],
    scenarios: ['button'],
    treatments: [],
  })
  const task = scenario({prompt: 'Create a page'})

  expectTypeOf(baseline.runners).toEqualTypeOf<Array<Runner>>()
  expectTypeOf(comparison.runners).toEqualTypeOf<Array<Runner>>()
  expectTypeOf(task.tags).toEqualTypeOf<Array<string>>()

  // @ts-expect-error Experiment targets are mutually exclusive.
  experiment({name: 'both', description: '', models: [], scenarios: [], benchmark: 'baseline', treatments: []})
  // @ts-expect-error JavaScript setup callbacks have not been migrated.
  scenario({prompt: 'Create a page', setup() {}})
  // @ts-expect-error Unsupported runner names are rejected.
  benchmark({name: 'baseline', description: '', models: [], capabilities: [], runners: ['unknown']})
})
