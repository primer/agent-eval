import fs from 'node:fs/promises'
import path from 'node:path'
import type {BenchmarkOutput, BenchmarkTrialOutput, CheckSummary} from '@primer/agent-eval'
import {readBenchmarkOutput} from './result-files'
import {formatChecks, sortTrialGroups, summarizeTrials} from './check-results'

const BENCHMARK_RESULTS_DIR = path.resolve(process.cwd(), '..', 'results', 'benchmarks')

export type BenchmarkComparison = {
  checks: string
  outputTokens: string
  premiumRequests: string
  aiCredits: string
  sessionTime: string
  apiTime: string
}

export type BenchmarkPageResults = {
  date: string
  comparison: BenchmarkComparison
  scenarios: Array<{
    id: string
    comparison: BenchmarkComparison
    models: Array<BenchmarkOverviewResult>
  }>
  capabilities: Array<{
    id: string
    name: string
    comparison: BenchmarkComparison
    scenarios: BenchmarkPageResults['scenarios']
  }>
}

export type BenchmarkOverviewResult = {
  id: string
  model: string
  reasoningEffort: string
  comparison: BenchmarkComparison
}

export type BenchmarkTrendMetricId = string

export type BenchmarkTrendMetricDefinition = {
  id: BenchmarkTrendMetricId
  label: string
  unit?: string
  percentage?: boolean
}

export type BenchmarkTrendMetric = {
  value: number | null
  raw: string
  change: number | null
  controlValue: number | null
  controlRaw: string | null
}

export type BenchmarkTrendPoint = {
  id: string
  date: string
  capabilityId: string | null
  model: string
  reasoningEffort: string
  metrics: Record<BenchmarkTrendMetricId, BenchmarkTrendMetric>
}

export type BenchmarkOverviewData = {
  date: string | null
  results: Array<BenchmarkOverviewResult>
  trends: Array<BenchmarkTrendPoint>
  metrics: Array<BenchmarkTrendMetricDefinition>
  capabilities: Array<{id: string; name: string}>
}

type OutputCandidate = {
  filepath: string
  date: string
}

export type BenchmarkRun = {
  id: string
  name: string
  directory: string
  date: Date
  output: BenchmarkOutput
}

function isRunDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

async function getDatedCandidates(benchmarkId: string): Promise<Array<OutputCandidate>> {
  const directory = path.join(BENCHMARK_RESULTS_DIR, benchmarkId)
  try {
    const entries = await fs.readdir(directory, {withFileTypes: true})
    const candidates = await Promise.all(
      entries
        .filter(entry => {
          return entry.isDirectory() && isRunDate(entry.name)
        })
        .map(async entry => {
          const filepath = path.join(directory, entry.name, 'output.json')
          try {
            await fs.access(filepath)
            return {filepath, date: entry.name}
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
              return null
            }
            throw error
          }
        }),
    )
    return candidates.filter((candidate): candidate is OutputCandidate => {
      return candidate !== null
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw error
  }
}

function getPercentDelta(control: number | null, value: number | null): number | null {
  if (control === null || value === null) {
    return null
  }
  if (control === 0) {
    return value === 0 ? 0 : null
  }
  return ((value - control) / control) * 100
}

function formatPercentDelta(control: number | null, value: number | null): string {
  const delta = getPercentDelta(control, value)
  if (delta === null) {
    return 'N/A'
  }
  return delta === 0 ? '0%' : `${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US', {maximumFractionDigits: 2}).format(value)
}

function formatCredits(value: number): string {
  return new Intl.NumberFormat('en-US', {maximumFractionDigits: 3}).format(value)
}

function formatDuration(milliseconds: number): string {
  const seconds = milliseconds / 1000
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`
  }
  return `${Math.floor(seconds / 60)}m ${(seconds % 60).toFixed(1)}s`
}

function getTreatments(output: BenchmarkOutput): {controlTreatmentId: string; benchmarkTreatmentId: string} {
  const control = [...output.treatments].find(([, treatment]) => {
    return treatment.name === 'Control'
  })
  const benchmark = [...output.treatments].find(([, treatment]) => {
    return treatment.name === 'Benchmark'
  })
  if (!control || !benchmark) {
    throw new Error(`Benchmark "${output.id}" results must include Control and Benchmark treatments`)
  }
  return {controlTreatmentId: control[0], benchmarkTreatmentId: benchmark[0]}
}

function getSummaries(trials: Array<BenchmarkTrialOutput>, output: BenchmarkOutput) {
  const {controlTreatmentId, benchmarkTreatmentId} = getTreatments(output)
  for (const trial of trials) {
    if (trial.treatmentId !== controlTreatmentId && trial.treatmentId !== benchmarkTreatmentId) {
      throw new Error(`Unexpected benchmark treatment "${trial.treatmentId}" for trial "${trial.id}"`)
    }
  }
  return {
    control: summarizeTrials(
      trials.filter(trial => {
        return trial.treatmentId === controlTreatmentId
      }),
    ),
    benchmark: summarizeTrials(
      trials.filter(trial => {
        return trial.treatmentId === benchmarkTreatmentId
      }),
    ),
  }
}

function createComparison(trials: Array<BenchmarkTrialOutput>, output: BenchmarkOutput): BenchmarkComparison {
  if (trials.length === 0) {
    return {
      checks: 'N/A',
      outputTokens: 'N/A',
      premiumRequests: 'N/A',
      aiCredits: 'N/A',
      sessionTime: 'N/A',
      apiTime: 'N/A',
    }
  }
  const {control, benchmark} = getSummaries(trials, output)
  function usage(
    key: 'outputTokens' | 'premiumRequests' | 'aiCredits' | 'sessionDurationMs' | 'totalApiDurationMs',
    format: (value: number) => string,
  ) {
    const value = benchmark.runs === 0 ? null : benchmark[key]
    if (value === null) {
      return 'N/A'
    }
    return `${format(value)} (${formatPercentDelta(control.runs > 0 ? control[key] : null, value)})`
  }
  return {
    checks: formatChecks(benchmark, control),
    outputTokens: usage('outputTokens', formatNumber),
    premiumRequests: usage('premiumRequests', formatNumber),
    aiCredits: usage('aiCredits', formatCredits),
    sessionTime: usage('sessionDurationMs', formatDuration),
    apiTime: usage('totalApiDurationMs', formatDuration),
  }
}

function groupTrialsByModel(trials: Array<BenchmarkTrialOutput>): Array<Array<BenchmarkTrialOutput>> {
  const groups = new Map<string, Array<BenchmarkTrialOutput>>()
  for (const trial of trials) {
    const key = JSON.stringify([trial.model.name, trial.model.reasoningEffort])
    const group = groups.get(key) ?? []
    group.push(trial)
    groups.set(key, group)
  }
  return [...groups.values()]
}

function createModelResults(
  trials: Array<BenchmarkTrialOutput>,
  output: BenchmarkOutput,
): Array<BenchmarkOverviewResult> {
  if (trials.length === 0) {
    return []
  }
  const {benchmarkTreatmentId} = getTreatments(output)
  return sortTrialGroups(groupTrialsByModel(trials), benchmarkTreatmentId).map(group => {
    const {model} = group[0]
    return {
      id: JSON.stringify([model.name, model.reasoningEffort]),
      model: model.name,
      reasoningEffort: model.reasoningEffort,
      comparison: createComparison(group, output),
    }
  })
}

function createTrendMetric(
  value: number | null,
  raw: string,
  controlValue: number | null,
  controlRaw: string,
): BenchmarkTrendMetric {
  return {value, raw, change: getPercentDelta(controlValue, value), controlValue, controlRaw}
}

type CheckRollup = Pick<CheckSummary, 'type' | 'unit' | 'direction' | 'sum' | 'count' | 'skipped' | 'errors'> & {
  expected: number
}

type CheckDimension = Pick<CheckSummary, 'scenarioId' | 'type' | 'unit' | 'direction'> & {
  key: string
}

function getCheckDimensions(checks: Array<Map<string, CheckSummary>>): Array<CheckDimension> {
  const dimensions = new Map<string, CheckSummary>()
  for (const summary of checks) {
    for (const [key, check] of summary) {
      dimensions.set(key, check)
    }
  }
  return [...dimensions].map(([key, check]) => {
    return {key, ...check}
  })
}

function getCheckGroupKey(check: CheckDimension): string {
  return JSON.stringify(['checks', check.type, check.unit ?? null, check.direction ?? null])
}

// Pools the union of both treatments' check dimensions by type, unit, and direction.
function rollupChecks({
  checks,
  scenarioRuns,
  dimensions,
}: {
  checks: Map<string, CheckSummary>
  scenarioRuns: Map<string, number>
  dimensions: Array<CheckDimension>
}): Map<string, CheckRollup> {
  const rollups = new Map<string, CheckRollup>()
  for (const dimension of dimensions) {
    const key = getCheckGroupKey(dimension)
    const rollup = rollups.get(key) ?? {
      type: dimension.type,
      unit: dimension.unit,
      direction: dimension.direction,
      sum: 0,
      count: 0,
      skipped: 0,
      errors: 0,
      expected: 0,
    }
    rollup.expected += scenarioRuns.get(dimension.scenarioId) ?? 0
    const check = checks.get(dimension.key)
    if (check) {
      rollup.sum += check.sum
      rollup.count += check.count
      rollup.skipped += check.skipped
      rollup.errors += check.errors
    }
    rollups.set(key, rollup)
  }
  return rollups
}

function getRollupValue(rollup: CheckRollup | undefined): number | null {
  return rollup && rollup.count > 0 ? rollup.sum / rollup.count : null
}

function formatRollupValue(rollup: CheckRollup | undefined): string {
  const value = getRollupValue(rollup)
  let formatted =
    value === null
      ? 'N/A'
      : rollup?.type === 'outcomes'
        ? `${value.toFixed(1)}%`
        : `${value}${rollup?.unit ? ` ${rollup.unit}` : ''}`
  const notes: Array<string> = []
  if (rollup && rollup.count !== rollup.expected) {
    notes.push(`${rollup.count}/${rollup.expected} check results with values`)
  }
  if (rollup && rollup.skipped > 0) {
    notes.push(`${rollup.skipped} skipped`)
  }
  if (rollup && rollup.errors > 0) {
    notes.push(`${rollup.errors} ${rollup.errors === 1 ? 'error' : 'errors'}`)
  }
  if (notes.length > 0) {
    formatted += ` [${notes.join('; ')}]`
  }
  return formatted
}

function createTrendPoint(
  date: string,
  trials: Array<BenchmarkTrialOutput>,
  output: BenchmarkOutput,
  capabilityId: string | null,
  definitions: Map<string, BenchmarkTrendMetricDefinition>,
): BenchmarkTrendPoint {
  const {model} = trials[0]
  const {control, benchmark} = getSummaries(trials, output)
  const metrics: BenchmarkTrendPoint['metrics'] = {}
  for (const [id, key, scale, format] of [
    ['aiCredits', 'aiCredits', 1, formatCredits],
    ['sessionTime', 'sessionDurationMs', 1000, formatDuration],
    ['apiTime', 'totalApiDurationMs', 1000, formatDuration],
  ] as const) {
    const value = benchmark.runs > 0 ? benchmark[key] : null
    const baseline = control.runs > 0 ? control[key] : null
    metrics[id] = createTrendMetric(
      value === null ? null : value / scale,
      value === null ? 'N/A' : format(value),
      baseline === null ? null : baseline / scale,
      baseline === null ? 'N/A' : format(baseline),
    )
  }
  // Validate matching check types, units, and directions before comparing them.
  formatChecks(benchmark, control)
  const dimensions = getCheckDimensions([control.checks, benchmark.checks])
  const benchmarkChecks = rollupChecks({...benchmark, dimensions})
  const controlChecks = rollupChecks({...control, dimensions})
  for (const [id, rollup] of new Map([...controlChecks, ...benchmarkChecks])) {
    definitions.set(id, {
      id,
      label:
        rollup.type === 'outcomes'
          ? 'Checks'
          : `Checks (${rollup.unit ?? 'unitless'}, ${rollup.direction ?? 'no direction'})`,
      unit: rollup.type === 'outcomes' ? '%' : rollup.unit,
      percentage: rollup.type === 'outcomes',
    })
    metrics[id] = createTrendMetric(
      getRollupValue(benchmarkChecks.get(id)),
      formatRollupValue(benchmarkChecks.get(id)),
      getRollupValue(controlChecks.get(id)),
      formatRollupValue(controlChecks.get(id)),
    )
  }
  return {
    id: JSON.stringify([date, capabilityId, model.name, model.reasoningEffort]),
    date,
    capabilityId,
    model: model.name,
    reasoningEffort: model.reasoningEffort,
    metrics,
  }
}

export function getBenchmarkOverviewData(runs: Array<BenchmarkRun>): BenchmarkOverviewData {
  const latest = runs[0]
  const capabilities = new Map<string, {id: string; name: string}>()
  for (const run of runs) {
    for (const capability of run.output.capabilities.values()) {
      if (!capabilities.has(capability.id)) {
        capabilities.set(capability.id, {id: capability.id, name: capability.name})
      }
    }
  }
  const definitions = new Map<string, BenchmarkTrendMetricDefinition>(
    [
      {id: 'aiCredits', label: 'AI credits'},
      {id: 'sessionTime', label: 'Session time', unit: 's'},
      {id: 'apiTime', label: 'API time', unit: 's'},
    ].map(metric => {
      return [metric.id, metric]
    }),
  )
  const trends = runs.flatMap(run => {
    const trials = [...run.output.trials.values()]
    return [null, ...run.output.capabilities.keys()].flatMap(capabilityId => {
      const capabilityTrials =
        capabilityId === null
          ? trials
          : trials.filter(trial => {
              return trial.capabilityId === capabilityId
            })
      return groupTrialsByModel(capabilityTrials).map(group => {
        return createTrendPoint(run.name, group, run.output, capabilityId, definitions)
      })
    })
  })
  for (const point of trends) {
    for (const id of definitions.keys()) {
      point.metrics[id] ??= createTrendMetric(null, 'N/A', null, 'N/A')
    }
  }
  return {
    date: latest?.name ?? null,
    results: latest ? createModelResults([...latest.output.trials.values()], latest.output) : [],
    trends,
    metrics: [...definitions.values()],
    capabilities: [...capabilities.values()],
  }
}

async function readBenchmarkRun(benchmarkId: string, candidate: OutputCandidate): Promise<BenchmarkRun | null> {
  const output = await readBenchmarkOutput(candidate.filepath)
  if (output === null) {
    return null
  }
  if (output.id !== benchmarkId) {
    throw new Error(`Benchmark ID "${output.id}" does not match "${benchmarkId}" in ${candidate.filepath}`)
  }
  return {
    id: candidate.date,
    name: candidate.date,
    directory: path.dirname(candidate.filepath),
    date: new Date(`${candidate.date}T00:00:00.000Z`),
    output,
  }
}

export async function listBenchmarkRuns(benchmarkId: string): Promise<Array<BenchmarkRun>> {
  const candidates = (await getDatedCandidates(benchmarkId)).toSorted((a, b) => {
    return b.date.localeCompare(a.date)
  })
  const runs: Array<BenchmarkRun> = []
  for (const candidate of candidates) {
    const run = await readBenchmarkRun(benchmarkId, candidate)
    if (run) {
      runs.push(run)
    }
  }
  return runs
}

export async function getBenchmarkRun(benchmarkId: string, date: string): Promise<BenchmarkRun | null> {
  if (!isRunDate(date)) {
    return null
  }
  const candidate = (await getDatedCandidates(benchmarkId)).find(candidate => {
    return candidate.date === date
  })
  return candidate ? readBenchmarkRun(benchmarkId, candidate) : null
}

function createScenarioResults(
  trials: Array<BenchmarkTrialOutput>,
  output: BenchmarkOutput,
  scenarioIds: Iterable<string> = new Set(
    trials.map(trial => {
      return trial.scenarioId
    }),
  ),
): BenchmarkPageResults['scenarios'] {
  return [...new Set(scenarioIds)].map(id => {
    const scenarioTrials = trials.filter(trial => {
      return trial.scenarioId === id
    })
    return {
      id,
      comparison: createComparison(scenarioTrials, output),
      models: createModelResults(scenarioTrials, output),
    }
  })
}

export function getBenchmarkPageResults(run: BenchmarkRun | undefined): BenchmarkPageResults | null {
  if (!run) {
    return null
  }
  const output = run.output
  const trials = [...output.trials.values()]
  return {
    date: run.name,
    comparison: createComparison(trials, output),
    scenarios: createScenarioResults(trials, output),
    capabilities: [...output.capabilities.values()].map(capability => {
      const capabilityTrials = trials.filter(trial => {
        return trial.capabilityId === capability.id
      })
      return {
        id: capability.id,
        name: capability.name,
        comparison: createComparison(capabilityTrials, output),
        scenarios: createScenarioResults(capabilityTrials, output, capability.scenarioIds),
      }
    }),
  }
}
