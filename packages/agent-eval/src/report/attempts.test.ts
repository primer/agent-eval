import {expect, test} from 'vitest'
import type {CheckOutput} from '../check'
import {createAttemptReport} from './attempts'

function outcomes(...statuses: Array<'passed' | 'failed' | 'skipped'>): Array<CheckOutput> {
  return [
    {
      check: {name: 'correctness', files: []},
      result: {
        type: 'outcomes',
        outcomes: statuses.map(status => ({type: 'outcome', status, annotations: []})),
      },
    },
  ]
}

function reportFor(total: number, checks: Array<Array<CheckOutput>>) {
  const trials = checks.map((checks, offset) => {
    const id = `trial-${offset + 1}`
    const trial = {
      attempt: {groupId: 'trial-1', total, index: offset + 1},
      scenarioId: 'example',
      treatmentId: 'control',
      runner: 'copilot-cli',
      model: {name: 'gpt-5.5', reasoningEffort: 'medium'},
      checks,
    } as const
    return [id, trial] as const
  })
  const report = createAttemptReport({
    trials: new Map(trials),
    capabilities: new Map(),
    treatments: new Map([['control', {name: 'Control'}]]),
  })

  return report
    ?.split('\n\n')[1]
    .split('\n')
    .slice(2)
    .map(row =>
      row
        .trim()
        .split(/\s{2,}/)
        .slice(-6),
    )
}

test('reports at-least-one and all-success probabilities from binary attempt outcomes', () => {
  const rows = reportFor(4, [
    outcomes('passed', 'skipped'),
    outcomes('failed', 'passed'),
    outcomes('passed'),
    outcomes('failed'),
  ])

  expect(rows).toEqual([
    ['4/4', '4', '2', '1', '50.0%', '50.0%'],
    ['4/4', '4', '2', '2', '83.3%', '25.0%'],
    ['4/4', '4', '2', '3', '100.0%', '12.5%'],
    ['4/4', '4', '2', '4', '100.0%', '6.3%'],
  ])
})

test('does not treat missing attempts as failures or report partial-group estimates', () => {
  expect(reportFor(4, [outcomes('passed'), outcomes('failed')])).toEqual([['2/4', '2', '1', '-', 'N/A', 'N/A']])
})

test('does not score attempts from skips, numeric measurements, or errored checks', () => {
  const rows = reportFor(4, [
    outcomes('passed'),
    outcomes('skipped'),
    [
      {
        check: {name: 'size', files: []},
        result: {type: 'measurements', measurements: [{type: 'measurement', value: 1, annotations: []}]},
      },
    ],
    [
      ...outcomes('passed'),
      {
        check: {name: 'other', files: []},
        result: {type: 'outcomes', outcomes: [{type: 'error', message: 'Checker unavailable', annotations: []}]},
      },
    ],
  ])

  expect(rows).toEqual([['4/4', '1', '1', '-', 'N/A', 'N/A']])
})
