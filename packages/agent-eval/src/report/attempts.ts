import type {CheckOutput} from '../check'
import type {Trial} from '../trial/trial'
import {formatTable, type TableRow} from './format'

type AttemptTrial = Pick<Trial, 'attempt' | 'model' | 'runner'> & {
  capabilityId?: string
  scenarioId: string
  treatmentId: string
  checks: Array<CheckOutput>
}

type AttemptReportOutput = {
  trials: ReadonlyMap<string, AttemptTrial>
  capabilities: ReadonlyMap<string, {name: string}>
  treatments: ReadonlyMap<string, {name: string}>
}

type AttemptGroup = {
  key: string
  trial: AttemptTrial
  total: number
  scores: Map<number, boolean | undefined>
}

function gradeAttempt(checks: Array<CheckOutput>): boolean | undefined {
  let passed: boolean | undefined
  for (const {result} of checks) {
    const values = result.type === 'outcomes' ? result.outcomes : result.measurements
    for (const value of values) {
      if (value.type === 'error') {
        return undefined
      }
      if (value.type === 'outcome' && value.status !== 'skipped') {
        passed = (passed ?? true) && value.status === 'passed'
      }
    }
  }
  return passed
}

function formatAttemptGroup(group: AttemptGroup, output: AttemptReportOutput): Array<TableRow> {
  const {trial, scores, total} = group
  let scored = 0
  let passed = 0
  for (const score of scores.values()) {
    if (score !== undefined) {
      scored += 1
      passed += Number(score)
    }
  }

  const row = {
    Treatment: output.treatments.get(trial.treatmentId)?.name ?? trial.treatmentId,
    Runner: trial.runner,
    Capability: trial.capabilityId ? (output.capabilities.get(trial.capabilityId)?.name ?? trial.capabilityId) : '',
    Scenario: trial.scenarioId,
    Model: trial.model.name,
    'Reasoning Effort': trial.model.reasoningEffort,
    Attempts: `${scores.size}/${total}`,
    Scored: scored,
    Passed: passed,
  }
  if (scored !== total) {
    return [{...row, k: '-', 'Pass@k': 'N/A', 'Pass^k': 'N/A'}]
  }

  const rows: Array<TableRow> = []
  let nonePass = 1
  for (let k = 1; k <= total; k += 1) {
    // Compute C(total - passed, k) / C(total, k) incrementally to avoid large binomial coefficients.
    nonePass *= Math.max(0, (total - passed - k + 1) / (total - k + 1))
    rows.push({
      ...row,
      k,
      'Pass@k': `${((1 - nonePass) * 100).toFixed(1)}%`,
      'Pass^k': `${((passed / total) ** k * 100).toFixed(1)}%`,
    })
  }
  return rows
}

function createAttemptReport(output: AttemptReportOutput): string | undefined {
  const groups = new Map<string, AttemptGroup>()
  for (const trial of output.trials.values()) {
    const {attempt} = trial
    if (!attempt) {
      continue
    }

    const key = JSON.stringify([
      trial.treatmentId,
      trial.runner,
      trial.capabilityId,
      trial.scenarioId,
      trial.model.name,
      trial.model.reasoningEffort,
    ])
    const group: AttemptGroup = groups.get(attempt.groupId) ?? {key, trial, total: attempt.total, scores: new Map()}
    if (group.key !== key || group.total !== attempt.total || group.scores.has(attempt.index)) {
      throw new Error(`Inconsistent metadata for attempt group "${attempt.groupId}"`)
    }
    group.scores.set(attempt.index, gradeAttempt(trial.checks))
    groups.set(attempt.groupId, group)
  }
  if (groups.size === 0) {
    return undefined
  }

  const rows = [...groups.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .flatMap(group => formatAttemptGroup(group, output))
  return [
    'Attempt reliability',
    formatTable(rows, [
      'Treatment',
      'Runner',
      ...(output.capabilities.size > 0 ? ['Capability'] : []),
      'Scenario',
      'Model',
      'Reasoning Effort',
      'Attempts',
      'Scored',
      'Passed',
      'k',
      'Pass@k',
      'Pass^k',
    ]),
    'Pass@k estimates at least one success; Pass^k estimates success on all k independent attempts. ' +
      'Both require a complete group of scored attempts.',
  ].join('\n\n')
}

export {createAttemptReport}
